// A room's live avatars belong to its current sockets. Its declared rules,
// NPCs, clocks and earned balances can outlive all sockets. No game code is
// evaluated here. Every operation has a fixed shape and a bounded cost.
const max = 999999;
const maxSeconds = 7 * 86400;
const checkpointMs = 60000;
const integer = (n, low = 0, high = max) => Number.isInteger(n) && n >= low && n <= high;
const signed = n => integer(n, -max);
const validAccount = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const clamp = n => Math.max(-max, Math.min(max, n));
const next = (n, steps = 1) => (n - 1 + steps) % max + 1;
const entity = e => [e.id, e.x, e.y, e.dir, e.hp, e.rev];
const counter = c => [c.id, c.total, c.count];
const operations = new Map([
  ["spawn", 6], ["patrol", 3], ["timer", 3], ["attr", 3], ["arena", 4],
  ["chest", 5], ["loot", 1], ["opened", 1],
  ["hero", 2], ["step", 2], ["hit", 1],
]);

function check(valid) {
  if (!valid) throw new Error("Invalid world action");
}

function dueAt(state) {
  let due = 0;
  for (const record of [...state.entities, ...state.clocks]) {
    if (record.at && (!due || record.at < due)) due = record.at;
  }
  return due;
}

// All timestamps are absolute milliseconds. Catch up in one bounded pass,
// even after a long shutdown. A patrol starts at home, moves right, then
// reflects at each endpoint. One delayed tick only emits the final position.
function advance(state, now, emit) {
  for (const c of state.clocks) {
    if (now < c.at) continue;
    const cycles = Math.floor((now - c.at) / c.period) + 1;
    c.total = clamp(c.total + cycles * c.amount);
    c.count = Math.min(max, c.count + cycles);
    c.at += cycles * c.period;
    emit(c.zone, "clock", counter(c));
  }
  for (const e of state.entities) {
    if (!e.at || now < e.at) continue;
    let steps = 0;
    if (!e.hp) {
      steps++;
      e.hp = e.maxHp;
      e.x = e.home;
      e.dir = 2;
      e.phase = 0;
      e.at = e.period ? e.at + e.period : 0;
    }
    if (e.at && now >= e.at) {
      const cycles = Math.floor((now - e.at) / e.period) + 1;
      steps += cycles;
      const r = e.radius;
      e.phase = (e.phase + cycles) % (4 * r);
      e.x = e.home + r - Math.abs((e.phase + r) % (4 * r) - 2 * r);
      e.dir = e.phase > r && e.phase <= 3 * r ? 4 : 6;
      e.at += cycles * e.period;
    }
    // A respawn and each patrol step advance the same revision whether a
    // player observed the intermediate positions or the world was asleep.
    e.rev = next(e.rev, steps);
    emit(e.zone, "entity", entity(e));
  }
}

// Keep SQLite out of the Worker dependency graph. Only the standalone
// process injects a DatabaseSync handle. A defeat and its reward share one
// commit, with a generation check against another writer's stale copy.
function persistence(db, work, roomVersions) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS party_worlds (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      generation INTEGER NOT NULL, due INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(work,room,rules)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS party_balances (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      account TEXT NOT NULL, balance INTEGER NOT NULL,
      PRIMARY KEY(work,room,rules,account)
    ) WITHOUT ROWID;
  `);
  const select = db.prepare("SELECT generation,due,body FROM party_worlds WHERE work=? AND room=? AND rules=?");
  const count = db.prepare("SELECT COUNT(*) AS n FROM party_worlds WHERE work=?");
  const versions = db.prepare("SELECT COUNT(*) AS n FROM party_worlds WHERE work=? AND room=?");
  const insert = db.prepare("INSERT INTO party_worlds(work,room,rules,generation,due,body) VALUES(?,?,?,1,?,?)");
  const update = db.prepare(`UPDATE party_worlds SET generation=generation+1, due=?, body=?
    WHERE work=? AND room=? AND rules=? AND generation=?`);
  const balances = db.prepare("SELECT COUNT(*) AS n FROM party_balances WHERE work=?");
  const balance = db.prepare("SELECT balance FROM party_balances WHERE work=? AND room=? AND rules=? AND account=?");
  const pay = db.prepare("INSERT OR REPLACE INTO party_balances(work,room,rules,account,balance) VALUES(?,?,?,?,?)");
  return {
    read: room => select.get(work, room.id, room.rules),
    wallet: (room, user) => balance.get(work, room.id, room.rules, user)?.balance ?? 0,
    save(world, body, at, payment) {
      const key = [work, world.room.id, world.room.rules];
      db.exec("BEGIN IMMEDIATE");
      try {
        if (world.generation) {
          check(update.run(at, body, ...key, world.generation).changes === 1);
        } else {
          check(count.get(work).n < 128 && versions.get(work, world.room.id).n < roomVersions);
          insert.run(...key, at, body);
        }
        if (payment) {
          const user = [...key, payment.account];
          const previous = balance.get(...user);
          check(previous || balances.get(work).n < 65536);
          payment.total = clamp((previous?.balance ?? 0) + payment.amount);
          pay.run(...user, payment.total);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

export function createWorld({db, work, clock = Date.now, owner, requireOwner = false, roomVersions = 4} = {}) {
  if (db) check(typeof work === "string" && work.length > 0);
  if (db && owner !== undefined) check(validAccount(owner));
  if (db) check(integer(roomVersions, 1, 128));
  const store = db ? persistence(db, work, roomVersions) : null;
  const active = new Map();
  let interval;
  const key = room => room.id + "/" + room.rules;
  const live = (room, p) => room.mode === 2 && !p.role && room.players.includes(p);
  const identity = p => store && validAccount(p.account) ? p.account : "";
  const read = room => {
    const row = store?.read(room);
    return {
      room, due: row?.due ?? 0, generation: row?.generation ?? 0,
      state: row ? JSON.parse(row.body) : {owner: "", entities: [], clocks: [], areas: []},
      heroes: new Map(), balances: new Map(),
    };
  };
  function publish(w, zone, name, values, snapshotPeer) {
    for (const peer of w.room.players) if (peer.zone === zone && peer !== snapshotPeer) w.emit(peer, name, values);
  }
  function commit(w, state, payment) {
    const due = dueAt(state);
    if (store) store.save(w, JSON.stringify(state), due, payment);
    w.state = state;
    w.due = due;
    w.generation++;
    w.dirty = false;
    w.checkpoint = clock() + checkpointMs;
  }
  function checkpoint(w) {
    // Only deterministic progress is deferred. The last saved deadlines
    // still recover it even if the server crashes or a checkpoint fails.
    if (!w.dirty) return;
    try { commit(w, w.state); }
    catch (error) {
      w.checkpoint = clock() + checkpointMs;
      console.error("Party world checkpoint failed", error.message);
    }
  }
  function refresh(w, now, snapshotPeer) {
    if (!w.due || w.due > now) return;
    const notices = [];
    advance(w.state, now, (...event) => notices.push(event));
    w.due = dueAt(w.state);
    if (store) {
      w.dirty = true;
      if (now >= w.checkpoint) checkpoint(w);
    }
    for (const event of notices) publish(w, ...event, snapshotPeer);
  }
  function current(room, emit, now, snapshotPeer) {
    const id = key(room);
    let w = active.get(id);
    if (w?.room !== room) {
      w = read(room);
      // Checkpoint an overdue wake once, without scanning sleeping worlds.
      w.checkpoint = w.due && w.due <= now ? now : now + checkpointMs;
      active.set(id, w);
      if (store && !interval) {
        interval = setInterval(run, 1000);
        interval.unref?.();
      }
    }
    w.emit = emit;
    refresh(w, now, snapshotPeer);
    return w;
  }

  function forgetHero(w, p, leaving = false) {
    const old = w.heroes.get(p);
    if (!old) return;
    w.heroes.delete(p);
    const gone = [old.id, 0, 0, 0, 0, 0];
    for (const peer of w.room.players) {
      // Delta clients remove the old seat while applying the roster remap.
      // Changing zones has no such remap and always requires a tombstone.
      if (peer.zone === old.zone && !(leaving && peer.rosterDelta === true)) w.emit(peer, "entity", gone);
    }
  }
  function reseat(room) {
    const w = active.get(key(room));
    if (w?.room !== room) return;
    for (const [peer, hero] of w.heroes) hero.id = -peer.seat;
  }
  function sync(room, p, emit, snapshot = emit) {
    if (!live(room, p)) return;
    // The joining peer gets the resulting state in the snapshot. Only
    // already-present peers need pending timer and patrol notifications.
    const w = current(room, emit, clock(), p);
    if (w.heroes.get(p)?.zone !== p.zone) forgetHero(w, p);
    // Seats may be compacted after a departure. Rebind every avatar before
    // making the first new snapshot, not only the recipient's own avatar.
    reseat(room);
    for (const hero of w.heroes.values()) if (hero.zone === p.zone) snapshot(p, "entity", entity(hero));
    for (const e of w.state.entities) if (e.zone === p.zone) {
      snapshot(p, "entity", entity(e));
      for (const [field, value] of Object.entries(e.attrs)) snapshot(p, "attr", [e.id, Number(field), value]);
    }
    for (const c of w.state.clocks) if (c.zone === p.zone) snapshot(p, "clock", counter(c));
    const user = identity(p);
    if (user) w.balances.set(p, store.wallet(room, user));
    snapshot(p, "wallet", [w.balances.get(p) ?? 0]);
  }
  function leave(room, p, emit) {
    const w = active.get(key(room));
    if (w?.room !== room) return;
    w.emit = emit;
    forgetHero(w, p, true);
    w.balances.delete(p);
    if (!room.players.some(other => other !== p)) {
      checkpoint(w);
      active.delete(key(room));
      if (!active.size) stop();
    }
  }

  function command(room, p, name, args, emit) {
    if (!operations.has(name)) return null;
    check(live(room, p) && Array.isArray(args) && args.length === operations.get(name) && args.every(Number.isInteger));
    const now = clock();
    const w = current(room, emit, now);
    const zone = p.zone;
    const player = identity(p);
    // A visitor spawning before the first arena would block its creation.
    if (store && !w.state.owner) {
      if (owner || requireOwner) check(!!owner && player === owner);
      const grant = p.connection?.grant;
      if (grant) check(grant.init === true && (grant.rules === undefined || grant.rules === room.rules) &&
        (grant.expires === undefined || now < grant.expires));
    }
    const area = w.state.areas.find(a => a.zone === zone);
    const valid = (x, y) => integer(x) && integer(y) && (!area || (x < area.width && y < area.height));
    const hero = w.heroes.get(p);

    if (name === "hero") {
      const [x, y] = args;
      check(valid(x, y) && (!area || (x === area.x && y === area.y)));
      if (hero) return entity(hero);
      const avatar = {id: -p.seat, zone, x, y, dir: 2, hp: 1, rev: 1, move: 0, attack: 0};
      w.heroes.set(p, avatar);
      publish(w, zone, "entity", entity(avatar));
      return entity(avatar);
    }
    if (name === "step") {
      const [dx, dy] = args;
      check(hero?.zone === zone && now >= hero.move && Math.abs(dx) + Math.abs(dy) === 1);
      check(valid(hero.x + dx, hero.y + dy));
      hero.x += dx;
      hero.y += dy;
      hero.dir = dx ? (dx > 0 ? 6 : 4) : (dy > 0 ? 2 : 8);
      hero.rev = next(hero.rev);
      hero.move = now + 40;
      publish(w, zone, "entity", entity(hero));
      return entity(hero);
    }

    const [id, a, b] = args;
    check(integer(id, 1));
    const here = item => item.zone === zone && item.id === id;
    const previous = w.state.entities.find(here);
    if (name === "loot" || name === "opened") {
      const box = w.state.chests?.find(here);
      check(box && (!store || player));
      if (box.scope === 1) check(player);
      if (box.scope === 2) check(player && integer(p.team, 1));
      const group = box.scope === 1 ? "user/" + player : box.scope === 2 ? "team/" + p.team : "world";
      const taken = box.claims.includes(group);
      if (name === "opened") return [Number(taken)];
      check(hero?.zone === zone && Math.abs(hero.x - box.x) + Math.abs(hero.y - box.y) === 1);
      if (taken) return [0, w.balances.get(p) ?? 0];
      check(w.state.chests.reduce((n, item) => n + item.claims.length, 0) < 4096);
      const state = structuredClone(w.state);
      state.chests.find(here).claims.push(group);
      const payment = player ? {account: player, amount: box.prize} : null;
      commit(w, state, payment);
      const total = payment?.total ?? clamp((w.balances.get(p) ?? 0) + box.prize);
      for (const peer of room.players) if (p === peer || (player && identity(peer) === player)) {
        w.balances.set(peer, total);
        emit(peer, "wallet", [total]);
      }
      return [1, total];
    }
    if (name === "hit") {
      check(hero?.zone === zone && now >= hero.attack && previous?.hp > 0);
      check(Math.abs(hero.x - previous.x) + Math.abs(hero.y - previous.y) === 1);
      const state = structuredClone(w.state);
      const enemy = state.entities.find(here);
      enemy.rev = next(enemy.rev);
      if (--enemy.hp === 0) enemy.at = enemy.respawn ? now + enemy.respawn : 0;
      const won = !enemy.hp && enemy.bounty;
      const payment = won && player ? {account: player, amount: enemy.bounty} : null;
      commit(w, state, payment);
      hero.attack = now + 150;
      publish(w, zone, "entity", entity(enemy));
      if (won) {
        const total = payment?.total ?? clamp((w.balances.get(p) ?? 0) + enemy.bounty);
        for (const peer of room.players) if (p === peer || (player && identity(peer) === player)) {
          w.balances.set(peer, total);
          emit(peer, "wallet", [total]);
        }
      }
      return entity(enemy);
    }

    // A configured builder may join after another player. Existing worlds
    // keep their own builder even if the service default changes.
    const builder = w.state.owner || owner;
    if (store) check(player && (builder ? player === builder : room.players[0] === p));
    else check(room.players[0] === p);
    const state = structuredClone(w.state);
    state.owner = player;

    if (name === "arena") {
      const [width, height, x, y] = args;
      check(integer(width, 1) && integer(height, 1) && integer(x, 0, width - 1) && integer(y, 0, height - 1));
      if (area) {
        check(area.width === width && area.height === height && area.x === x && area.y === y);
        return args;
      }
      check(state.areas.length < 64 && !state.chests?.some(e => e.zone === zone) && !state.entities.some(e => e.zone === zone) &&
        ![...w.heroes.values()].some(h => h.zone === zone));
      state.areas.push({zone, width, height, x, y});
      commit(w, state);
      return args;
    }
    if (name === "chest") {
      const [, x, y, scope, prize] = args;
      check(valid(x, y) && integer(scope, 0, 2) && (scope === 0 || store) && integer(prize, 1));
      const boxes = state.chests ??= [];
      const old = boxes.find(here);
      if (old) {
        check(old.x === x && old.y === y && old.scope === scope && old.prize === prize);
        return args;
      }
      check(boxes.length < 128);
      boxes.push({id, zone, x, y, scope, prize, claims: []});
      commit(w, state);
      return args;
    }
    if (name === "timer") {
      check(integer(a, 0, maxSeconds) && signed(b) && (a || !b));
      const existing = state.clocks.find(here);
      if (existing && existing.period === a * 1000 && existing.amount === b) return counter(existing);
      if (!a) state.clocks = state.clocks.filter(c => !here(c));
      else {
        check(existing || state.clocks.length < 32);
        const c = existing ?? {id, zone, count: 0, total: 0};
        Object.assign(c, {at: now + a * 1000, period: a * 1000, amount: b});
        if (!existing) state.clocks.push(c);
      }
      commit(w, state);
      const record = state.clocks.find(here);
      const values = record ? counter(record) : [id, 0, 0];
      publish(w, zone, "clock", values);
      return values;
    }

    let enemy = state.entities.find(here);
    if (name === "spawn") {
      const [, x, y, hp, seconds, bounty] = args;
      check(valid(x, y) && integer(hp, 1) && integer(seconds, 0, maxSeconds) && integer(bounty));
      if (enemy) {
        check(enemy.home === x && enemy.y === y && enemy.maxHp === hp &&
          enemy.respawn === seconds * 1000 && enemy.bounty === bounty);
        return entity(enemy);
      }
      check(state.entities.length < 128);
      enemy = {id, zone, x, home: x, y, dir: 2, hp, maxHp: hp, respawn: seconds * 1000, bounty,
        at: 0, period: 0, radius: 0, phase: 0, attrs: {}, rev: 1};
      state.entities.push(enemy);
    } else if (name === "patrol") {
      check(enemy && integer(a, 0, 999) && integer(b, 0, maxSeconds) && Boolean(a) === Boolean(b));
      check(valid(enemy.home - a, enemy.y) && valid(enemy.home + a, enemy.y));
      if (enemy.radius === a && enemy.period === b * 1000) return entity(enemy);
      Object.assign(enemy, {radius: a, period: b * 1000, x: enemy.home, phase: 0, rev: next(enemy.rev)});
      if (enemy.hp) enemy.at = a ? now + enemy.period : 0;
    } else {
      check(name === "attr" && enemy && integer(a, 1) && signed(b));
      if (b) {
        check(enemy.attrs[a] || Object.keys(enemy.attrs).length < 16);
        enemy.attrs[a] = b;
      } else delete enemy.attrs[a];
      commit(w, state);
      publish(w, zone, "attr", args);
      return args;
    }
    commit(w, state);
    const values = entity(enemy);
    publish(w, zone, "entity", values);
    return values;
  }

  function tick() {
    const now = clock();
    for (const w of active.values()) refresh(w, now);
  }
  function run() {
    try { tick(); } catch (error) { console.error("Party world tick failed", error.message); }
  }
  function stop() {
    clearInterval(interval);
    interval = undefined;
  }
  function close() {
    stop();
    for (const w of active.values()) checkpoint(w);
    active.clear();
  }
  return {command, sync, reseat, leave, tick, close};
}
