// The dedicated service owns the SQLite connection and authenticates the member.
// Room numbers, rules and map zones are taken from the session, never the request.
// Only committed messages, personal bests and completed runs survive disconnect.
const arity = {post: 3, notes: 1, erase: 1, flag: 1, score: 2, rank: 2,
  record: 1, sample: 4, publish: 0, ghost: 2, point: 2};
const maxInt = 2147483647;
const maxFrame = 215999;
const maxSamples = 3600;
const stride = 16; // frame, X, Y and direction as signed little-endian integers
const valid = (n, min = 0, max = maxInt) => Number.isInteger(n) && n >= min && n <= max;
const ensure = ok => { if (!ok) throw new RangeError("Invalid async party command"); };
const capacity = ok => { if (!ok) throw new Error("Async party limit reached"); };

// One job per transaction. Two connections posting in the same instant cannot
// both take the final slot or replace a personal best with a lower score.
function write(db, job) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = job();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// A burst covers a simultaneous first page, feed and rank lookup for
// 128 distinct players. Only the first ghost page reads its SQLite BLOB.
const readBurst = 64, readRate = 24, poolBurst = 2048, poolRate = 1024;
const refill = (bucket, now, burst, rate) => Math.min(burst, bucket.balance + (now - bucket.at) * rate / 1000);

// Both protocols share a single SQLite connection per service. Keep the
// identity independent of protocol version, room, board, socket and ticket.
export function createReadBudget(clock = Date.now) {
  const readers = new Map();
  const pool = {at: clock(), balance: poolBurst};
  function chargeRead(owner, cost) {
    // Share both budgets across connections, boards, seasons and courses.
    // Account denials consume no pool tokens, and vice versa.
    const now = Math.max(clock(), pool.at);
    const prev = readers.get(owner);
    const balance = prev ? refill(prev, now, readBurst, readRate) : readBurst;
    if (balance < cost) return false;
    const available = refill(pool, now, poolBurst, poolRate);
    if (available < cost) return false;
    if (!prev && readers.size >= 4096) {
      // Oldest successful read first. Never evict a depleted identity to
      // make space for a new one or scan the map in the request path.
      const key = readers.keys().next().value;
      if (refill(readers.get(key), now, readBurst, readRate) < readBurst) return false;
      readers.delete(key);
    }
    pool.at = now;
    pool.balance = available - cost;
    readers.delete(owner);
    readers.set(owner, {at: now, balance: balance - cost});
    return true;
  }
  return chargeRead;
}

export function makeAsyncPlay(db, work, clock = Date.now, chargeRead = createReadBudget(clock)) {
  ensure(/^[1-9]\d{0,8}$/.test(work));
  db.exec(`
    CREATE TABLE IF NOT EXISTS party_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id <= 2147483647),
      scope TEXT NOT NULL, owner TEXT NOT NULL, template INTEGER NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS party_notes_feed ON party_notes(scope, id);
    CREATE INDEX IF NOT EXISTS party_notes_author ON party_notes(scope, owner);
    CREATE TABLE IF NOT EXISTS party_flags (
      note INTEGER NOT NULL REFERENCES party_notes(id) ON DELETE CASCADE,
      reporter TEXT NOT NULL, PRIMARY KEY(note, reporter)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS party_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id <= 2147483647),
      scope TEXT NOT NULL, board INTEGER NOT NULL, owner TEXT NOT NULL, score INTEGER NOT NULL,
      UNIQUE(scope, owner, board)
    );
    CREATE INDEX IF NOT EXISTS party_scores_board ON party_scores(scope, board, score DESC, id);
    CREATE TABLE IF NOT EXISTS party_ghosts (
      id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id <= 2147483647),
      scope TEXT NOT NULL, course INTEGER NOT NULL, owner TEXT NOT NULL, last INTEGER NOT NULL,
      samples INTEGER NOT NULL, trace BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS party_ghosts_feed ON party_ghosts(scope, course, id);
    CREATE INDEX IF NOT EXISTS party_ghosts_author ON party_ghosts(scope, owner, course, id);
  `);
  const query = sql => db.prepare(sql);
  const noteCount = query("SELECT count(*) n FROM party_notes");
  const authorCount = query("SELECT count(*) n FROM party_notes WHERE scope=? AND owner=?");
  const zoneCount = query("SELECT count(*) n FROM party_notes WHERE scope=?");
  const post = query("INSERT INTO party_notes(scope,owner,template,a,b) VALUES(?,?,?,?,?)");
  // An individual report hides the note for its reporter. Three independent
  // reports hide it for the entire zone, including all subsequent readers.
  const notes = query(`SELECT id,template,a,b,owner=? mine FROM party_notes
    WHERE scope=? AND id<? AND NOT EXISTS (SELECT 1 FROM party_flags WHERE note=id AND reporter=?)
    AND (SELECT count(*) FROM party_flags WHERE note=id)<3 ORDER BY id DESC LIMIT 1`);
  const erase = query("DELETE FROM party_notes WHERE scope=? AND owner=? AND id=?");
  const removeFlags = query("DELETE FROM party_flags WHERE note=?");
  const flag = query(`INSERT INTO party_flags(note,reporter)
    SELECT id,? FROM party_notes WHERE scope=? AND id=? AND owner<>?
      AND (SELECT count(*) FROM party_flags WHERE note=id)<3 ON CONFLICT DO NOTHING`);

  const scoreCount = query("SELECT count(*) n FROM party_scores");
  const boards = query("SELECT count(*) n FROM party_scores WHERE scope=? AND owner=?");
  const entries = query("SELECT count(*) n FROM party_scores WHERE scope=? AND board=?");
  const best = query("SELECT id,score FROM party_scores WHERE scope=? AND owner=? AND board=?");
  const submit = query("INSERT INTO party_scores(scope,owner,board,score) VALUES(?,?,?,?)");
  const improve = query("UPDATE party_scores SET score=? WHERE id=?");
  const place = query(`SELECT count(*)+1 pos FROM party_scores WHERE scope=? AND board=?
    AND (score>? OR (score=? AND id<?))`);
  const rank = query(`SELECT id,score,owner=? mine FROM party_scores
    WHERE scope=? AND board=? ORDER BY score DESC,id LIMIT 1 OFFSET ?`);

  const runCount = query("SELECT count(*) n FROM party_ghosts");
  const runs = query("SELECT count(*) n FROM party_ghosts WHERE scope=?");
  const uploads = query("SELECT count(*) n FROM party_ghosts WHERE scope=? AND owner=?");
  const prune = query(`DELETE FROM party_ghosts WHERE id IN (SELECT id FROM party_ghosts
    WHERE scope=? AND owner=? AND course=? ORDER BY id DESC LIMIT -1 OFFSET 3)`);
  const save = query("INSERT INTO party_ghosts(scope,owner,course,last,samples,trace) VALUES(?,?,?,?,?,?)");
  const ghosts = query(`SELECT id,last,samples,owner=? mine FROM party_ghosts
    WHERE scope=? AND course=? AND id<? ORDER BY id DESC LIMIT 1`);
  const load = query("SELECT last,samples,trace FROM party_ghosts WHERE scope=? AND id=?");

  // Bound writes even if one signed account opens multiple sessions. Samples
  // use the existing transport budget instead and allocate no database rows.
  const writers = new Map();
  function charge(account) {
    const now = clock();
    const state = writers.get(account);
    if (!state && writers.size >= 4096) {
      for (const [key, writer] of writers) if (now - writer.at >= 60000) writers.delete(key);
      capacity(writers.size < 4096);
    }
    const balance = state ? Math.min(32, state.balance + Math.max(0, now - state.at) / 1000) : 32;
    capacity(balance >= 1);
    writers.set(account, {balance: balance - 1, at: now});
  }

  let drafts = new WeakMap();
  let playback = new WeakMap();
  function command(room, p, name, args) {
    if (typeof name !== "string" || !Object.hasOwn(arity, name)) return null;
    const account = p.account;
    if (typeof account !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(account) || p.role)
      throw new Error("A signed player is required");
    ensure(room.mode === 2 && valid(room.id, 1, 999999) && valid(room.rules) && valid(p.zone));
    ensure(Array.isArray(args) && args.length === arity[name] && args.every(n => valid(n, -2147483648)));
    const scope = [work, room.id, room.rules, p.zone].join("/");
    const [a, b, c, d] = args;
    if (name === "notes") {
      ensure(valid(a));
      if (!chargeRead(account, 4)) return -10;
      const row = notes.get(account, scope, a || maxInt + 1, account);
      return row ? [row.id, row.template, row.a, row.b, row.mine] : [];
    }
    if (name === "rank") {
      ensure(valid(a, 1, 999999) && valid(b, 1, 1024));
      if (!chargeRead(account, Math.ceil(b / 256))) return -10;
      const row = rank.get(account, scope, a, b - 1);
      return row ? [row.id, row.score, row.mine] : [];
    }
    if (name === "ghost") {
      ensure(valid(a, 1, 999999) && valid(b));
      if (!chargeRead(account, 1)) return -10;
      const row = ghosts.get(account, scope, a, b || maxInt + 1);
      return row ? [row.id, row.last, row.samples, row.mine] : [];
    }
    if (name === "point") {
      ensure(valid(a, 1) && valid(b));
      // Cache one immutable track per reader. A later upload cannot alter a
      // run being played. A sparse recording holds the last known position.
      let run = playback.get(p);
      if (!run || run.scope !== scope || run.id !== a) {
        if (!chargeRead(account, 4)) return -10;
        const row = load.get(scope, a);
        if (!row) return [-1];
        ensure(valid(row.samples, 1, maxSamples) && row.trace.length === row.samples * stride);
        run = {scope, id: a, last: row.last, samples: row.samples, trace: Buffer.from(row.trace)};
        playback.set(p, run);
      }
      if (b > run.last) return [-1];
      let lo = 0, hi = run.samples;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (run.trace.readInt32LE(mid * stride) <= b) lo = mid;
        else hi = mid;
      }
      return [0, 4, 8, 12].map(offset => run.trace.readInt32LE(lo * stride + offset));
    }
    if (name === "sample") {
      const draft = drafts.get(p);
      ensure(draft && draft.scope === scope && draft.owner === account && valid(a, 0, maxFrame) &&
        (draft.samples ? a > draft.last : a === 0) && valid(d, 0, 9));
      capacity(draft.samples < maxSamples);
      const offset = draft.samples * stride;
      draft.trace.writeInt32LE(a, offset);
      draft.trace.writeInt32LE(b, offset + 4);
      draft.trace.writeInt32LE(c, offset + 8);
      draft.trace.writeInt32LE(d, offset + 12);
      draft.last = a;
      draft.samples++;
      return [draft.samples];
    }

    charge(account);
    if (name === "record") {
      ensure(valid(a, 1, 999999));
      drafts.set(p, {scope, owner: account, course: a, samples: 0, trace: Buffer.alloc(maxSamples * stride)});
      return [a];
    }
    const result = write(db, () => {
      if (name === "post") {
        ensure(valid(a, 1, 9999) && valid(b, 0, 9999) && valid(c, 0, 9999));
        capacity(authorCount.get(scope, account).n < 16 && zoneCount.get(scope).n < 256 && noteCount.get().n < 32768);
        return [post.run(scope, account, a, b, c).lastInsertRowid];
      }
      if (name === "erase" || name === "flag") {
        ensure(valid(a, 1));
        if (name === "flag") return [flag.run(account, scope, a, account).changes];
        const removed = erase.run(scope, account, a).changes;
        if (removed) removeFlags.run(a);
        return [removed];
      }
      if (name === "score") {
        ensure(valid(a, 1, 999999));
        let row = best.get(scope, account, a);
        if (!row) {
          capacity(boards.get(scope, account).n < 128 && entries.get(scope, a).n < 1024 && scoreCount.get().n < 65536);
          row = {id: submit.run(scope, account, a, b).lastInsertRowid, score: b};
        } else if (b > row.score) {
          improve.run(b, row.id);
          row.score = b;
        }
        return [row.id, row.score, place.get(scope, a, row.score, row.score, row.id).pos];
      }
      const draft = drafts.get(p);
      ensure(name === "publish" && draft && draft.scope === scope && draft.owner === account && draft.samples > 0);
      // Keep up to four recent runs from one author per course.
      prune.run(scope, account, draft.course);
      capacity(uploads.get(scope, account).n < 16 && runs.get(scope).n < 128 && runCount.get().n < 1024);
      const {course, last, samples, trace} = draft;
      const id = save.run(scope, account, course, last, samples, trace.subarray(0, samples * stride)).lastInsertRowid;
      return [id, last, samples];
    });
    if (name === "publish") drafts.delete(p);
    return result;
  }

  return {
    command,
    leave(room, p) {
      drafts.delete(p);
      playback.delete(p);
    },
    close() {
      writers.clear();
      drafts = new WeakMap();
      playback = new WeakMap();
    },
  };
}
