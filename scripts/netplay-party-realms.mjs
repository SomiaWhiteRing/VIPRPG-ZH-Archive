import { realmsStore } from "./netplay-party-realms-store.mjs";

// V2 realms are independent from party room membership. Cap both the number
// of published definitions AND the amount of state one definition can create.
const max = 999999, week = 604800;
const valid = (x, min = 0, high = max) => Number.isInteger(x) && x >= min && x <= high;
const account = x => typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x);
const bump = (x, steps = 1) => (x - 1 + steps) % max + 1;
const clamp = x => Math.max(-max, Math.min(max, x));
const arity = new Map(Object.entries({
  "build start": 3, "build temp": 3, "build zone": 2, "build instance": 2, "build key": 1,
  "build arena": 4, "build spawn": 5, "build prize": 2, "build attr": 3,
  "build patrol": 3, "build timer": 3, "build shared": 4, "build personal": 4, "build team": 4,
  "build publish": 0, "build cancel": 0, "world visit": 3, "world enter": 3, "world go": 1,
  "world hit": 1, "world step": 2, "world loot": 1, "world opened": 1, "world wallet": 0,
  "world cas": 3, "world get": 1, "world leave": 0, "raid enter": 1, "raid leave": 0,
  "raid get": 1, "raid cas": 3,
}));
class Failure extends Error {
  constructor(status) { super("Realm action rejected"); this.status = status; }
}
function requireValue(ok, status = -5) {
  if (!ok) throw new Failure(status);
}

function edit(draft, op, args) {
  const {design} = draft;
  const [id, a, b, c, d] = args;
  if (op === "build key") {
    requireValue(valid(id, 1));
    requireValue(design.keys[id] || Object.keys(design.keys).length < 256, -10);
    design.keys[id] = 1;
    return;
  }
  if (op === "build zone" || op === "build instance") {
    const raid = op === "build instance";
    requireValue(!raid || draft.persistent, -3);
    requireValue(valid(id, 1) && valid(a, 1, design.cap));
    const areas = raid ? design.templates : design.zones;
    if (areas[id]) requireValue(areas[id].cap === a, -8);
    else {
      requireValue(draft.count.areas < 64, -10);
      draft.count.areas++;
      areas[id] = {id, cap: a, monsters: {}, timers: {}, chests: {}};
    }
    draft.current = areas[id];
    return;
  }
  const z = draft.current;
  requireValue(z, -6);
  if (op === "build arena") {
    requireValue(valid(id, 1) && valid(a, 1) && valid(b, 0, id - 1) && valid(c, 0, a - 1));
    requireValue(!z.arena || z.arena.every((v, i) => v === args[i]), -8);
    z.arena = [...args];
    return;
  }
  requireValue(z.arena, -6);
  const inside = (x, y) => valid(x, 0, z.arena[0] - 1) && valid(y, 0, z.arena[1] - 1);
  requireValue(valid(id, 1));
  if (op === "build timer") {
    requireValue(valid(a, 0, week) && valid(b, -max) && (a || !b));
    if (!a) {
      if (z.timers[id]) draft.count.timers--;
      delete z.timers[id];
      return;
    }
    if (!z.timers[id]) {
      requireValue(draft.count.timers < 32, -10);
      draft.count.timers++;
    }
    z.timers[id] = {id, period: a * 1000, amount: b};
    return;
  }
  if (op === "build shared" || op === "build personal" || op === "build team") {
    requireValue(draft.persistent || op === "build shared", -3);
    requireValue(inside(a, b) && valid(c, 1));
    const old = z.chests[id];
    if (old) requireValue(old.x === a && old.y === b && old.prize === c && old.scope === op, -8);
    else {
      requireValue(draft.count.chests < 128, -10);
      draft.count.chests++;
      z.chests[id] = {id, x: a, y: b, prize: c, scope: op};
    }
    return;
  }
  const actor = z.monsters[id];
  if (op === "build spawn") {
    requireValue(inside(a, b) && valid(c, 1) && valid(d, 0, week));
    if (actor) requireValue(actor.x === a && actor.y === b && actor.hp === c && actor.respawn === d * 1000, -8);
    else {
      requireValue(draft.count.monsters < 128, -10);
      draft.count.monsters++;
      z.monsters[id] = {id, x: a, y: b, hp: c, respawn: d * 1000, prize: 0, radius: 0, period: 0, attrs: {}};
    }
    return;
  }
  requireValue(actor, -1);
  if (op === "build prize") {
    requireValue(valid(a));
    actor.prize = a;
  } else if (op === "build attr") {
    requireValue(valid(a, 1) && valid(b, -max));
    if (!b) delete actor.attrs[a];
    else {
      requireValue(actor.attrs[a] || Object.keys(actor.attrs).length < 16, -10);
      actor.attrs[a] = b;
    }
  } else {
    requireValue(op === "build patrol" && valid(a, 0, 999) && valid(b, 0, week) &&
      !!a === !!b && inside(actor.x - a, actor.y) && inside(actor.x + a, actor.y));
    actor.radius = a;
    actor.period = b * 1000;
  }
}

// Monsters store only the most recent hit and the start of its patrol cycle.
// Timers, movement and respawns are pure functions of absolute time, so even
// active patrols and long offline periods produce zero checkpoint writes.
function monsterView(model, hit, born, now) {
  let {origin, hp, revision} = hit ?? {origin: born, hp: model.hp, revision: 1};
  if (!hp) {
    if (model.respawn && now >= hit.lastHit + model.respawn) {
      origin = hit.lastHit + model.respawn;
      hp = model.hp;
      revision = bump(revision, steps(model, hit.lastHit - hit.origin) + 1);
    } else now = hit.lastHit;
  }
  const n = steps(model, now - origin);
  let x = model.x, dir = 2;
  if (n) {
    const r = model.radius, phase = n % (4 * r);
    x += r - Math.abs((phase + r) % (4 * r) - 2 * r);
    dir = phase > r && phase <= 3 * r ? 4 : 6;
  }
  return {origin, revision, row: [0, model.id, bump(revision, n), x, model.y, dir, hp]};
}

function steps(model, elapsed) {
  return model.period ? Math.max(0, Math.floor(elapsed / model.period)) : 0;
}

function zoneState(model, born, instance = 0) {
  return {model, born, instance, players: new Set(), held: 0, revision: 1, hits: new Map(),
    displayed: new Map(), clocks: new Map(), monsters: Object.values(model.monsters),
    timers: Object.values(model.timers), values: new Map()};
}

function progress(z, now, snapshot) {
  const rows = [];
  for (const m of z.monsters) {
    if (!snapshot && !m.period && !m.respawn) continue;
    const row = monsterView(m, z.hits.get(m.id), z.born, now).row;
    if (snapshot || z.displayed.get(m.id) !== row[2]) rows.push(row);
    if (!snapshot || z.players.size === 1) z.displayed.set(m.id, row[2]);
    if (snapshot) {
      for (const [k, val] of Object.entries(m.attrs)) rows.push([1, m.id, Number(k), val]);
    }
  }
  for (const timer of z.timers) {
    const n = Math.max(0, Math.floor((now - z.born) / timer.period));
    if (snapshot || z.clocks.get(timer.id) !== n)
      rows.push([2, timer.id, clamp(n * timer.amount), Math.min(max, n)]);
    if (!snapshot || z.players.size === 1) z.clocks.set(timer.id, n);
  }
  return rows;
}

function pages(rows) {
  // All rows are bounded integer tuples. Keep each payload below 8 KiB
  // including envelope, version and page metadata. Serialize once per zone.
  const result = [[]];
  let used = 0;
  for (const row of rows) {
    const cost = JSON.stringify(row).length + 1;
    if (used + cost > 7500) {
      used = 0;
      result.push([]);
    }
    result.at(-1).push(row);
    used += cost;
  }
  return result;
}

const hero = a => [0, a.id, a.rev, a.x, a.y, a.dir, 1];
const meta = a => [a.id, a.team, a.w.people.size, a.z.players.size, a.z.model.id,
  a.z.model.cap, a.z.revision, a.z.instance, Number(a.w.persistent)];

export function createRealms({db, work, owner, roomVersions = 4, clock = Date.now, limit = 32, zoneLimit = Infinity, emit}) {
  const store = db ? realmsStore(db, work, roomVersions) : null;
  const online = new Map(), drafts = new Map(), active = new Map(), reserved = new Set();
  // One synchronous SQLite writer is shared by every active realm. Charge
  // only mutations, not local display updates or failed comparisons.
  const writer = {};
  function writeBudget(actor) {
    const now = clock();
    const available = (obj, rate) => Math.min(2 * rate, (obj.tokens ?? 2 * rate)
      + Math.max(0, now - (obj.refill ?? now)) * rate / 1000);
    const w = actor.w;
    const local = available(actor, 16), realm = available(w, 256), all = available(writer, 512);
    requireValue(local >= 1 && realm >= 1 && all >= 1, -10);
    actor.tokens = local - 1;
    w.tokens = realm - 1;
    writer.tokens = all - 1;
    actor.refill = w.refill = writer.refill = now;
  }
  const transfers = new WeakMap();
  const instanceIds = new Set();
  let serial = 0, retireTimer, nextExpiry;
  // The surrounding connection sweep stops at zero sockets. Keep one
  // unreferenced timeout for expiring temporary rooms and empty instances;
  // a sleeping persistent world without those needs no timer or memory.
  function retireAfter(at) {
    if (retireTimer && nextExpiry <= at) return;
    clearTimeout(retireTimer);
    nextExpiry = at;
    retireTimer = setTimeout(() => {
      retireTimer = undefined;
      const now = clock();
      let next = Infinity;
      for (const w of active.values()) {
        expire(w, now);
        if (!w.persistent && w.expires > now) next = Math.min(next, w.expires);
        for (const raid of w.raids.values()) if (raid.expires > now) next = Math.min(next, raid.expires);
      }
      if (Number.isFinite(next)) retireAfter(next);
    }, Math.max(1, at - clock()));
    retireTimer.unref?.();
  }
  const key = (id, rules, persistent) => (persistent ? "p" : "t") + id + "/" + rules;
  function authorized(peer, id, rules, persistent, creator = false) {
    requireValue(valid(id, 1) && valid(rules));
    const g = peer.grant;
    requireValue(peer.id === id && (g?.rules === undefined || g.rules === rules), -4);
    if (persistent) {
      requireValue(store, -3);
      requireValue(account(peer.account) && g?.rules === rules, -4);
      if (creator) requireValue(owner === peer.account && g.init === true && clock() < g.expires, -4);
    }
  }

  function transfer(peer) {
    const now = clock();
    const prev = transfers.get(peer) ?? {count: 6, at: now};
    const count = Math.min(6, prev.count + Math.max(0, now - prev.at) / 500);
    requireValue(count >= 1, -10);
    transfers.set(peer, {at: now, count: count - 1});
  }
  function load(id, rules, persistent, data) {
    const w = {id, rules, persistent, ...data, people: new Map(), zones: new Map(), raids: new Map(),
      accounts: new Set(), claims: new Set(), next: 0};
    for (const model of Object.values(data.design.zones)) w.zones.set(model.id, zoneState(model, data.born));
    for (const hit of data.hits) w.zones.get(hit.zone).hits.set(hit.monster, hit);
    return w;
  }
  function cancel(peer) {
    const draft = drafts.get(peer);
    if (draft) reserved.delete(draft.key);
    drafts.delete(peer);
  }
  function build(peer, op, args) {
    const draft = drafts.get(peer);
    if (op === "build start" || op === "build temp") {
      const [id, rules, cap] = args, persistent = op === "build start";
      authorized(peer, id, rules, persistent, true);
      requireValue(!draft && !online.has(peer), -6);
      requireValue(valid(cap, 1, limit));
      const k = key(id, rules, persistent);
      if (active.has(k)) expire(active.get(k), clock());
      requireValue(!reserved.has(k) && (persistent || !active.has(k)), -2);
      requireValue(drafts.size < 32, -10);
      // The first successful temporary reservation establishes the host.
      // Other sockets cannot alter or publish the host's draft.
      reserved.add(k);
      drafts.set(peer, {key: k, id, rules, persistent, expires: clock() + 600000,
        count: {areas: 0, timers: 0, chests: 0, monsters: 0},
        design: {cap, zones: {}, templates: {}, keys: {}}});
      return [1];
    }
    requireValue(draft, -6);
    if (op === "build cancel") {
      cancel(peer);
      return [1];
    }
    requireValue(clock() < draft.expires, -7);
    if (op !== "build publish") {
      if (op === "build zone" && args[1] > zoneLimit) return [-10];
      edit(draft, op, args);
      return [1];
    }
    authorized(peer, draft.id, draft.rules, draft.persistent, true);
    const {id, rules, design} = draft;
    requireValue(Object.keys(design.zones).length > 0 && Object.values(design.zones).every(z => z.arena)
      && Object.values(design.templates).every(z => z.arena), -6);
    if (draft.persistent) {
      requireValue(store.publish(draft, peer.account, clock()), -8);
    } else {
      requireValue(active.size < 128, -10);
      const w = load(id, rules, false, {design, values: new Map(), born: clock(), hits: []});
      w.expires = w.born + 60000;
      active.set(draft.key, w);
      retireAfter(w.expires);
    }
    cancel(peer);
    return [1];
  }

  function send(a, packet) { emit(a.peer, "realm", packet); }
  function delta(z, rows) {
    if (!rows.length) return;
    for (const page of rows.length < 64 ? [rows] : pages(rows)) {
      const packet = [1, page];
      for (const a of z.players) send(a, packet);
    }
  }
  function snapshot(a, now) {
    const rows = progress(a.z, now, true);
    for (const other of a.z.players) rows.push(hero(other));
    const parts = pages(rows);
    for (let i = 0; i < parts.length; i++) send(a, [0, meta(a), i, parts.length, parts[i]]);
  }
  function remove(a, now) {
    if (!a.z) return;
    a.z.players.delete(a);
    a.z.revision = bump(a.z.revision);
    if (a.z.instance && !a.z.players.size) {
      a.z.expires = now + 10000;
      retireAfter(a.z.expires);
    }
  }
  function move(a, z, now, restore) {
    const old = a.z;
    remove(a, now);
    a.z = z;
    if (restore) {
      a.x = restore.x;
      a.y = restore.y;
      a.dir = restore.dir;
    } else {
      a.x = z.model.arena[2];
      a.y = z.model.arena[3];
      a.dir = 2;
    }
    a.rev = bump(a.rev);
    z.players.add(a);
    z.revision = bump(z.revision);
    z.expires = 0;
    // One combined presence + roster delta per affected peer. A player
    // changing zones does not cause unrelated zones to resend their state.
    const row = hero(a);
    const gone = [0, a.id, 0, 0, 0, 0, 0];
    for (const other of a.w.people.values()) {
      if (other === a) continue;
      if (other.z === z) send(other, [2, meta(other), row]);
      else if (other.z === old) send(other, [2, meta(other), gone]);
      else if (!old) send(other, [2, meta(other)]);
    }
    snapshot(a, now);
  }
  function enter(peer, args, persistent) {
    const [id, rules, zone] = args;
    authorized(peer, id, rules, persistent);
    requireValue(!drafts.has(peer) && !online.has(peer), -6);
    requireValue(valid(zone, 1));
    transfer(peer);
    const k = key(id, rules, persistent);
    let w = active.get(k);
    const now = clock();
    if (w && w.expires && now >= w.expires) {
      expire(w, now);
      w = active.get(k);
    }
    if (!w && persistent) {
      requireValue(active.size < 128, -10);
      const data = store.read(id, rules);
      requireValue(data, -1);
      w = load(id, rules, persistent, data);
    }
    requireValue(w, -1);
    const z = w.zones.get(zone);
    requireValue(z, -1);
    requireValue(w.people.size < Math.min(w.design.cap, limit) && z.players.size + z.held < z.model.cap, -2);
    requireValue(!persistent || !w.accounts.has(peer.account), -2);
    do { w.next = bump(w.next); } while (w.people.has(-w.next));
    const a = {peer, id: -w.next, w, rev: 0, nextMove: 0, nextHit: 0,
      team: persistent && valid(peer.team, 1) ? peer.team : 0,
      balance: persistent ? store.wallet(w, peer.account) : 0};
    online.set(peer, a);
    w.people.set(a.id, a);
    if (persistent) w.accounts.add(peer.account);
    w.expires = 0;
    active.set(k, w);
    move(a, z, now);
    return [1];
  }
  function expire(w, now) {
    for (const [k, room] of w.raids) if (room.expires && now >= room.expires) {
      w.raids.delete(k);
      instanceIds.delete(room.instance);
    }
    if (!w.people.size && !w.raids.size && (w.persistent || now >= w.expires))
      active.delete(key(w.id, w.rules, w.persistent));
  }

  function leave(peer) {
    cancel(peer);
    const a = online.get(peer);
    if (!a) return;
    const {w, z} = a;
    const now = clock();
    online.delete(peer);
    remove(a, now);
    if (a.back) a.back.z.held--;
    w.people.delete(a.id);
    w.accounts.delete(peer.account);
    const gone = [0, a.id, 0, 0, 0, 0, 0];
    for (const other of w.people.values()) {
      if (other.z === z) send(other, [2, meta(other), gone]);
      else send(other, [2, meta(other)]);
    }
    if (!w.people.size) {
      w.expires = now + 10000;
      if (!w.persistent) retireAfter(w.expires);
      expire(w, now);
    }
  }

  function enterRaid(a, id, now) {
    const {w, z} = a;
    requireValue(w.persistent, -3);
    requireValue(!a.back, -6);
    requireValue(a.team, -4);
    requireValue(valid(id, 1));
    const model = w.design.templates[id];
    requireValue(model, -1);
    const k = id + "/" + a.team;
    expire(w, now);
    let raid = w.raids.get(k);
    if (!raid) {
      requireValue(instanceIds.size < 128, -10);
      do { serial = bump(serial); } while (instanceIds.has(serial));
      instanceIds.add(serial);
      raid = zoneState(model, now, serial);
      w.raids.set(k, raid);
    }
    requireValue(raid.players.size < model.cap, -2);
    // Hold a real place in the parent zone without displaying a second hero.
    z.held++;
    a.back = {z, x: a.x, y: a.y, dir: a.dir};
    move(a, raid, now);
    return [1, raid.instance];
  }

  function progressKey(a, op, args) {
    const [id, expected, value] = args;
    const instance = op.startsWith("raid ");
    requireValue(!instance || a.z.instance, -6);
    requireValue(valid(id, 1));
    const values = instance ? a.z.values : a.w.values;
    const prev = values.get(id) ?? 0;
    if (op.endsWith(" get")) return [1, prev];
    requireValue(instance || a.w.design.keys[id], -4);
    requireValue(valid(expected, -max) && valid(value, -max));
    if (prev !== expected) return [1, 0, prev];
    if (value === prev) return [1, 1, value];
    requireValue(!value || prev || values.size < 256, -10);
    if (!instance && a.w.persistent) {
      writeBudget(a);
      store.update(a.w, id, value);
    }
    if (value) values.set(id, value);
    else values.delete(id);
    return [1, 1, value];
  }

  function box(a, op, id) {
    const {w, z} = a;
    const chest = z.model.chests[id];
    requireValue(chest, -1);
    const subject = chest.scope === "build personal" ? "user/" + a.peer.account
      : chest.scope === "build team" ? "team/" + a.team : "all";
    requireValue(chest.scope !== "build team" || a.team, -4);
    // Negative numbers distinguish durable template claims from public zone
    // claims. Never use an ephemeral instance ID in the ledger.
    const ref = [z.instance ? -z.model.id : z.model.id, id, subject];
    const taken = w.persistent ? store.opened(w, ref) : w.claims.has(ref.join("/"));
    if (op === "world opened") return [1, Number(taken)];
    requireValue(adjacent(a, chest.x, chest.y), -4);
    if (taken) return [1, 0, a.balance];
    const balance = clamp(a.balance + chest.prize);
    if (w.persistent) {
      writeBudget(a);
      store.save(w, a, balance, null, ref);
    } else w.claims.add(ref.join("/"));
    const amount = balance - a.balance;
    a.balance = balance;
    return [1, amount, balance];
  }

  function adjacent(a, x, y) { return Math.abs(a.x - x) + Math.abs(a.y - y) === 1; }

  function hit(a, id, now) {
    const {w, z} = a;
    const m = z.model.monsters[id];
    requireValue(m, -1);
    requireValue(now >= a.nextHit, -4);
    const prior = z.hits.get(id);
    requireValue(!prior || now >= prior.lastHit, -7);
    const {row, revision, origin} = monsterView(m, prior, z.born, now);
    requireValue(row[6] && adjacent(a, row[3], row[4]), -4);
    const damage = {zone: z.model.id, monster: id, hp: row[6] - 1, origin, revision: bump(revision), lastHit: now};
    const balance = clamp(a.balance + (damage.hp ? 0 : m.prize));
    if (w.persistent && (!z.instance || balance !== a.balance)) {
      writeBudget(a);
      store.save(w, a, balance, z.instance ? null : damage);
    }
    const amount = balance - a.balance;
    a.balance = balance;
    z.hits.set(id, damage);
    a.nextHit = now + 150;
    row[6] = damage.hp;
    row[2] = bump(row[2]);
    z.displayed.set(id, row[2]);
    delta(z, [row]);
    return [1, damage.hp, amount];
  }

  function run(peer, op, args) {
    requireValue(arity.has(op) && Array.isArray(args) && args.length === arity.get(op) && args.every(Number.isInteger));
    if (op.startsWith("build ")) return build(peer, op, args);
    if (op === "world enter" || op === "world visit") return enter(peer, args, op === "world enter");

    const a = online.get(peer);
    requireValue(a, -6);
    const {w, z} = a;
    const now = clock();
    if (op.endsWith(" get") || op.endsWith(" cas")) return progressKey(a, op, args);
    const [id, y] = args;
    if (op === "world leave") {
      requireValue(!a.back, -6);
      leave(peer);
      send(a, [3]);
      return [1];
    }
    if (op === "world wallet") return [1, a.balance];
    if (op === "world go") {
      requireValue(!a.back, -6);
      requireValue(valid(id, 1));
      const target = w.zones.get(id);
      requireValue(target, -1);
      if (target === z) return [1];
      requireValue(target.players.size + target.held < target.model.cap, -2);
      transfer(peer);
      move(a, target, now);
      return [1];
    }
    if (op === "raid enter") {
      transfer(peer);
      return enterRaid(a, id, now);
    }
    if (op === "raid leave") {
      requireValue(a.back, -6);
      const back = a.back;
      a.back = null;
      back.z.held--;
      move(a, back.z, now, back);
      return [1];
    }
    if (op === "world step") {
      requireValue(Math.abs(id) + Math.abs(y) === 1);
      requireValue(now >= a.nextMove && valid(a.x + id, 0, z.model.arena[0] - 1) &&
        valid(a.y + y, 0, z.model.arena[1] - 1), -4);
      a.x += id;
      a.y += y;
      a.dir = id ? (id > 0 ? 6 : 4) : y > 0 ? 2 : 8;
      a.rev = bump(a.rev);
      a.nextMove = now + 40;
      delta(z, [hero(a)]);
      return [1, a.x, a.y];
    }
    requireValue(valid(id, 1));
    if (op === "world hit") return hit(a, id, now);
    return box(a, op, id);
  }

  function command(peer, op, args) {
    try { return run(peer, op, args); }
    catch (error) {
      if (error instanceof Failure) return [error.status];
      if (!(error instanceof RangeError) && error?.code !== "ERR_SQLITE_ERROR") throw error;
      return [-10];
    }
  }
  function tick(now = clock()) {
    for (const [peer, draft] of drafts) if (now >= draft.expires) cancel(peer);
    for (const w of active.values()) {
      expire(w, now);
      if (!w.people.size) continue;
      for (const pool of [w.zones, w.raids]) for (const z of pool.values()) {
        if (z.players.size) delta(z, progress(z, now, false));
      }
    }
  }
  function close() {
    clearTimeout(retireTimer);
    retireTimer = undefined;
    active.clear();
    drafts.clear();
    reserved.clear();
    instanceIds.clear();
    online.clear();
  }
  return {command, leave, tick, close, get idle() { return !active.size && !drafts.size; }};
}
