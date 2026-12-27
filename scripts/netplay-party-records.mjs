// Dedicated service only. Reuse the v1 tables and database-wide quotas, but
// never the v1 numeric work/room/rules/zone namespace or its account keys.
import {makeAsyncPlay, createReadBudget} from "./netplay-party-async.mjs";

const max = 2147483647, limit = 3600, page = 40;
const int = (x, lo = 0, hi = max) => Number.isInteger(x) && x >= lo && x <= hi;
const arity = new Map([
  ["notes read", 3], ["notes words", 3], ["notes post", 5], ["notes erase", 3], ["notes flag", 3],
  ["rank submit", 3], ["rank mine", 2], ["rank read", 3],
  ["ghost find", 3], ["ghost load", 4], ["ghost publish", 3],
]);

export function createRecords({db, work, clock = Date.now, chargeRead = createReadBudget(clock)}) {
  if (!/^[1-9]\d{0,8}$/.test(work)) throw new TypeError("Invalid record work");
  const prepare = sql => db.prepare(sql);
  if (!prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='party_notes'").get()) {
    makeAsyncPlay(db, work, clock).close();
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS party_notes_owner ON party_notes(owner);
    CREATE INDEX IF NOT EXISTS party_scores_owner ON party_scores(owner);
    CREATE INDEX IF NOT EXISTS party_ghosts_owner ON party_ghosts(owner);
  `);
  const prefix = "v2/" + work + "/";
  const noteTotal = prepare("SELECT count(*) n FROM party_notes");
  const noteWork = prepare("SELECT count(*) n FROM party_notes WHERE owner=?");
  const noteBoard = prepare("SELECT count(*) n FROM party_notes WHERE scope=?");
  const noteMember = prepare("SELECT count(*) n FROM party_notes WHERE scope=? AND owner=?");
  const post = prepare("INSERT INTO party_notes(scope,owner,template,a,b) VALUES(?,?,?,?,?)");
  // Both halves of the read recheck visibility. No previously guessed or
  // previously visible note ID bypasses a later moderation decision.
  const visible = `AND NOT EXISTS (SELECT 1 FROM party_flags WHERE note=id AND reporter=?)
    AND (SELECT count(*) FROM party_flags WHERE note=id)<3`;
  const read = prepare(`SELECT id,template FROM party_notes WHERE scope=? AND id<? ${visible} ORDER BY id DESC LIMIT 1`);
  const words = prepare(`SELECT a,b FROM party_notes WHERE scope=? AND id=? ${visible}`);
  const erase = prepare("DELETE FROM party_notes WHERE scope=? AND owner=? AND id=?");
  const unflag = prepare("DELETE FROM party_flags WHERE note=?");
  const report = prepare(`INSERT INTO party_flags(note,reporter)
    SELECT id,? FROM party_notes WHERE scope=? AND id=? AND owner<>?
    AND (SELECT count(*) FROM party_flags WHERE note=id)<3 ON CONFLICT DO NOTHING`);
  const scoreTotal = prepare("SELECT count(*) n FROM party_scores");
  const scoreWork = prepare("SELECT count(*) n FROM party_scores WHERE owner=?");
  const scoreBoard = prepare("SELECT count(*) n FROM party_scores WHERE scope=? AND board=?");
  const best = prepare("SELECT id,score FROM party_scores WHERE scope=? AND owner=? AND board=?");
  const position = prepare(`SELECT count(*)+1 pos FROM party_scores WHERE scope=? AND board=?
    AND (score>? OR (score=? AND id<?))`);
  const rank = prepare(`SELECT score FROM party_scores
    WHERE scope=? AND board=? ORDER BY score DESC,id LIMIT 1 OFFSET ?`);
  // A higher personal best has a new arrival time. A tie never changes an
  // existing row, so reconnecting cannot displace an earlier equal score.
  const saveScore = prepare("INSERT OR REPLACE INTO party_scores(scope,board,owner,score) VALUES(?,?,?,?)");
  const runTotal = prepare("SELECT count(*) n FROM party_ghosts");
  const runWork = prepare("SELECT count(*) n FROM party_ghosts WHERE owner=?");
  const runCourse = prepare("SELECT count(*) n FROM party_ghosts WHERE scope=? AND course=?");
  const prune = prepare(`DELETE FROM party_ghosts WHERE id IN (SELECT id FROM party_ghosts
    WHERE scope=? AND owner=? AND course=? ORDER BY id DESC LIMIT -1 OFFSET 3)`);
  const saveRun = prepare("INSERT INTO party_ghosts(scope,owner,course,last,samples,trace) VALUES(?,?,?,?,?,?)");
  const find = prepare("SELECT id,last FROM party_ghosts WHERE scope=? AND course=? AND id<? ORDER BY id DESC LIMIT 1");
  const load = prepare("SELECT last,samples,trace FROM party_ghosts WHERE scope=? AND course=? AND id=?");
  const writers = new Map();
  let uploads = new WeakMap(), downloads = new WeakMap();
  function charge(owner) {
    const now = clock();
    const prev = writers.get(owner);
    if (!prev && writers.size >= 4096) {
      const key = writers.keys().next().value;
      if (now - writers.get(key).at < 60000) return false;
      writers.delete(key);
    }
    const balance = prev ? Math.min(32, prev.balance + Math.max(0, now - prev.at) / 1000) : 32;
    if (balance < 1) return false;
    writers.delete(owner);
    writers.set(owner, {at: now, balance: balance - 1});
    return true;
  }
  function publish(peer, scope, owner, course, samples) {
    const draft = uploads.get(peer);
    if (!draft || draft.scope !== scope || draft.owner !== owner || draft.course !== course ||
        draft.samples !== samples || draft.next !== samples) return [-6];
    prune.run(scope, owner, course);
    if (runCourse.get(scope, course).n >= 128 || runWork.get(owner).n >= 16 || runTotal.get().n >= 1024) return [-10];
    const id = saveRun.run(scope, owner, course, draft.last, samples, draft.trace).lastInsertRowid;
    return [1, id];
  }
  function chunk(peer, scope, owner, course, samples, offset, args) {
    if (!int(samples, 1, limit) || !int(offset, 0, samples - 1) || offset % page ||
        args.length !== 4 + 4 * Math.min(page, samples - offset)) return [-5];
    let draft = uploads.get(peer);
    if (!offset) {
      if (!charge(owner)) return [-10];
      uploads.delete(peer);
      draft = {scope, owner, course, samples, next: 0, last: -1, trace: Buffer.alloc(samples * 16)};
    }
    if (!draft || draft.scope !== scope || draft.owner !== owner || draft.course !== course ||
        draft.samples !== samples || draft.next !== offset) return [-6];
    let last = draft.last;
    for (let i = 4; i < args.length; i += 4) {
      if (!int(args[i], 0, 215999) || (last < 0 ? args[i] !== 0 : args[i] <= last) ||
          !int(args[i + 3], 0, 9)) return [-5];
      last = args[i];
    }
    for (let i = 4; i < args.length; i++) draft.trace.writeInt32LE(args[i], offset * 16 + (i - 4) * 4);
    draft.last = last;
    draft.next += args.length / 4 - 1;
    uploads.set(peer, draft);
    return [1, draft.next];
  }
  function download(peer, scope, owner, course, id, offset) {
    if (!int(id, 1) || !int(offset, 0, limit - 1) || offset % page) return [-5];
    let cached = downloads.get(peer);
    if (!offset) {
      if (!chargeRead(peer.account, 4)) return [-10];
      const row = load.get(scope, course, id);
      if (!row) return [-1];
      if (!int(row.samples, 1, limit) || row.trace.length !== 16 * row.samples) return [-8];
      cached = {scope, owner, course, id, next: 0, samples: row.samples, last: row.last, trace: Buffer.from(row.trace)};
    }
    if (!cached || cached.scope !== scope || cached.owner !== owner || cached.course !== course ||
        cached.id !== id || cached.next !== offset || offset >= cached.samples) return [-6];
    const end = Math.min(cached.samples, offset + page);
    const result = [1, cached.samples, cached.last];
    for (let i = offset * 16; i < end * 16; i += 4) result.push(cached.trace.readInt32LE(i));
    cached.next = end;
    if (end < cached.samples) downloads.set(peer, cached);
    else downloads.delete(peer);
    return result;
  }
  function command(peer, op, args) {
    if (op !== "ghost chunk" && !arity.has(op)) return [-3];
    if (peer?.grant?.records !== true || peer.role || typeof peer.account !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(peer.account)) return [-4];
    if (!Array.isArray(args) || args.length > 164 || (op !== "ghost chunk" && args.length !== arity.get(op)) ||
        !args.every(x => int(x, -2147483648))) return [-5];
    const [key, version, a, b, c] = args;
    if (!int(key, 1, 999999) || !int(version)) return [-5];
    const owner = prefix + peer.account;
    const scope = prefix + version + (op.startsWith("notes ") ? "/" + key : "");
    const lookup = row => position.get(scope, key, row.score, row.score, row.id).pos;
    switch (op) {
      case "notes read": {
        if (!int(a)) return [-5];
        // Visibility may require walking all 256 moderated entries.
        if (!chargeRead(peer.account, 4)) return [-10];
        const row = read.get(scope, a || max + 1, owner);
        return row ? [1, row.id, row.template] : [1, 0, 0];
      }
      case "notes words": {
        if (!int(a, 1)) return [-5];
        if (!chargeRead(peer.account, 1)) return [-10];
        const row = words.get(scope, a, owner);
        return row ? [1, row.a, row.b] : [-1];
      }
      case "rank read": {
        if (!int(a, 1, 1024)) return [-5];
        if (!chargeRead(peer.account, Math.ceil(a / 256))) return [-10];
        const row = rank.get(scope, key, a - 1);
        return row ? [1, 1, row.score] : [1, 0, 0];
      }
      case "rank mine": {
        if (!chargeRead(peer.account, 4)) return [-10];
        const row = best.get(scope, owner, key);
        return row ? [1, 1, row.score, lookup(row)] : [1, 0, 0, 0];
      }
      case "ghost find": {
        if (!int(a)) return [-5];
        if (!chargeRead(peer.account, 1)) return [-10];
        const row = find.get(scope, key, a || max + 1);
        return row ? [1, row.id, row.last] : [1, 0, 0];
      }
      case "ghost chunk": return chunk(peer, scope, owner, key, a, b, args);
      case "ghost load": return download(peer, scope, owner, key, a, b);
    }
    if (!charge(owner)) return [-10];
    function mutate() {
      switch (op) {
        case "notes post":
          if (!int(a, 1, 9999) || !int(b, 0, 9999) || !int(c, 0, 9999)) return [-5];
          if (noteMember.get(scope, owner).n >= 16 || noteBoard.get(scope).n >= 256 ||
              noteWork.get(owner).n >= 256 || noteTotal.get().n >= 32768) return [-10];
          post.run(scope, owner, a, b, c);
          return [1];
        case "notes flag":
          if (!int(a, 1)) return [-5];
          return report.run(owner, scope, a, owner).changes ? [1] : [-4];
        case "notes erase":
          if (!int(a, 1)) return [-5];
          if (!erase.run(scope, owner, a).changes) return [-4];
          unflag.run(a);
          return [1];
        case "rank submit": {
          let row = best.get(scope, owner, key);
          if (!row && (scoreBoard.get(scope, key).n >= 1024 || scoreWork.get(owner).n >= 128 ||
              scoreTotal.get().n >= 65536)) return [-10];
          if (!row || row.score < a) row = {id: saveScore.run(scope, key, owner, a).lastInsertRowid, score: a};
          return [1, row.score, lookup(row)];
        }
        case "ghost publish": return publish(peer, scope, owner, key, a);
        default: return [-3];
      }
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const answer = mutate();
      db.exec(answer[0] === 1 ? "COMMIT" : "ROLLBACK");
      if (answer[0] === 1 && op === "ghost publish") uploads.delete(peer);
      return answer;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    command,
    leave(peer) { uploads.delete(peer); downloads.delete(peer); },
    close() { writers.clear(); uploads = new WeakMap(); downloads = new WeakMap(); },
  };
}
