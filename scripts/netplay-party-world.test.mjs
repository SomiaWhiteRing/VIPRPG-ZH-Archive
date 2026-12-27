import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createWorld } from "./netplay-party-world.mjs";

function setup(t, persistent = false) {
  let now = 100000;
  const clock = () => now;
  const db = persistent ? new DatabaseSync(":memory:") : undefined;
  let world;
  function start(work = "1", owner, roomVersions) {
    world?.close();
    world = createWorld({db, work, clock, owner, roomVersions});
  }
  start();
  t.after(() => { world.close(); db?.close(); });
  function room(id = 8, rules = 1) {
    const r = {id, rules, players: [], mode: 2};
    const emit = (peer, name, values) => peer.inbox.push({name, values});
    function join(account, zone = 5, grant) {
      const p = {zone, account, seat: r.players.length + 1, inbox: []};
      if (grant) p.connection = {grant};
      r.players.push(p);
      world.sync(r, p, emit);
      return {
        p,
        call: (name, ...args) => world.command(r, p, name, args, emit),
        last: (name, id) => p.inbox.findLast(row => row.name === name && (id === undefined || id === row.values[0]))?.values,
        zone(next) {
          p.zone = next;
          p.inbox.length = 0;
          world.sync(r, p, emit);
        },
        leave() {
          r.players.splice(r.players.indexOf(p), 1);
          world.leave(r, p, emit);
          r.players.forEach((peer, index) => { peer.seat = index + 1; peer.inbox.length = 0; });
          for (const peer of r.players) world.sync(r, peer, emit);
        },
      };
    }
    return {r, join};
  }
  return {room, db, restart: start, tick(ms, run = true) { now += ms; if (run) world.tick(); }};
}

test("only the host can define NPCs and fields, scoped snapshots follow zone and seat changes", t => {
  const {room} = setup(t);
  const {join} = room();
  const a = join("a"), b = join("b"), c = join("c", 6);
  const spawn = p => p.call("spawn", 1, 3, 2, 4, 2, 10);
  assert.throws(() => spawn(b));
  assert.throws(() => a.call("attr", 1, 3, 77));
  spawn(a);
  assert.equal(b.last("entity")[4], 4);
  assert.equal(c.last("entity"), undefined);
  assert.throws(() => b.call("attr", 1, 3, 77));
  a.call("attr", 1, 3, 77);
  assert.deepEqual(b.last("attr"), [1, 3, 77]);
  assert.equal(c.last("attr"), undefined);
  b.call("hero", 3, 3);
  c.zone(5);
  assert.deepEqual(c.last("entity", 1), [1, 3, 2, 2, 4, 1]);
  assert.deepEqual(c.last("entity", -2), [-2, 3, 3, 2, 1, 1]);
  assert.deepEqual(c.last("attr"), [1, 3, 77]);
  a.call("attr", 1, 3, 0);
  assert.deepEqual(c.last("attr"), [1, 3, 0]);
  b.zone(6);
  assert.equal(c.last("entity", -2)[5], 0);
  assert.equal(b.last("entity"), undefined);
  assert.throws(() => b.call("hit", 1));
  b.zone(5);
  assert.equal(b.last("attr"), undefined);
  assert.throws(() => b.call("step", 1, 0));
  b.call("hero", 1, 1);
  a.leave();
  assert.deepEqual(c.last("entity", -1), [-1, 1, 1, 2, 1, 1]);
  b.call("attr", 1, 4, 7);
  b.leave();
  c.leave();
  assert.equal(room().join("a").last("entity"), undefined);
});

test("delta rosters remove and rebind heroes atomically; zone changes still notify all peers", t => {
  const world = createWorld();
  t.after(() => world.close());
  const [legacy, leaving, delta] = [1, 2, 3].map(seat => ({seat, zone: 1, rosterDelta: seat !== 1, inbox: []}));
  const room = {mode: 2, id: 4, rules: 1, players: [legacy, leaving, delta]};
  const emit = (p, name, values) => p.inbox.push([name, values]);
  const calls = [];
  const snapshot = (p, name, values) => calls.push([p.seat, name, values]);
  for (const p of room.players) world.sync(room, p, emit, snapshot);
  assert.deepEqual(calls, [[1, "wallet", [0]], [2, "wallet", [0]], [3, "wallet", [0]]]);
  for (const p of room.players) world.command(room, p, "hero", [1, 1], emit);
  assert.equal(calls.length, 3);
  legacy.inbox.length = delta.inbox.length = 0;
  room.players.splice(1, 1);
  world.leave(room, leaving, emit);
  delta.seat = 2;
  world.reseat(room);
  assert.deepEqual(legacy.inbox, [["entity", [-2, 0, 0, 0, 0, 0]]]);
  assert.deepEqual(delta.inbox, []);
  assert.equal(world.command(room, delta, "step", [0, 1], emit)[0], -2);
  legacy.zone = 2;
  world.sync(room, legacy, emit, snapshot);
  assert.deepEqual(delta.inbox.at(-1), ["entity", [-1, 0, 0, 0, 0, 0]]);
});

test("authoritative boundaries, movement cooldowns, one reward per defeat and timed respawn", t => {
  const {room, tick} = setup(t);
  const {join} = room();
  const a = join("a"), b = join("b");
  a.call("arena", 4, 4, 0, 0);
  a.call("arena", 4, 4, 0, 0);
  assert.throws(() => a.call("arena", 4, 6, 0, 0));
  assert.throws(() => a.call("hero", 0, 1));
  a.call("hero", 0, 0);
  b.call("hero", 0, 0);
  const spawn = () => a.call("spawn", 1, 2, 0, 2, 1, 9);
  spawn();
  assert.throws(() => a.call("spawn", 2, 4, 0, 2, 1, 9));
  assert.throws(() => a.call("patrol", 1, 2, 1));
  assert.throws(() => a.call("step", 1, 1));
  assert.throws(() => a.call("step", 2, 0));
  assert.throws(() => a.call("step", -1, 0));
  assert.throws(() => a.call("hit", 1));
  assert.deepEqual(a.call("step", 1, 0), [-1, 1, 0, 6, 1, 2]);
  assert.throws(() => a.call("step", 1, 0));
  assert.equal(a.call("hero", 0, 0)[1], 1);
  assert.equal(a.call("hit", 1)[4], 1);
  assert.throws(() => a.call("hit", 1));
  assert.equal(spawn()[4], 1);
  b.call("step", 1, 0);
  assert.equal(b.call("hit", 1)[4], 0);
  tick(999);
  assert.throws(() => a.call("hit", 1));
  assert.equal(spawn()[4], 0);
  assert.deepEqual(a.last("wallet"), [0]);
  assert.deepEqual(b.last("wallet"), [9]);
  tick(1);
  assert.equal(a.last("entity", 1)[4], 2);
  assert.equal(a.call("hit", 1)[4], 1);
  tick(150);
  assert.equal(a.call("hit", 1)[4], 0);
  assert.deepEqual(a.last("wallet"), [9]);
});

test("persistent identity, durable reward, atomic rollback, work/room/rules isolation", t => {
  const {db, room, restart, tick} = setup(t, true);
  const lobby = room();
  const guest = lobby.join("");
  assert.throws(() => guest.call("timer", 3, 2, 7));
  guest.leave();
  const a = lobby.join("a"), b = lobby.join("b");
  a.call("spawn", 1, 3, 2, 1, 0, 8);
  a.call("attr", 1, 1, -2);
  assert.throws(() => b.call("attr", 1, 1, 5));
  b.call("hero", 3, 1);
  db.exec("CREATE TRIGGER fail_pay BEFORE INSERT ON party_balances BEGIN SELECT RAISE(ABORT,'busy'); END");
  assert.throws(() => b.call("hit", 1), /busy/);
  assert.equal(b.last("entity", 1)[4], 1);
  assert.deepEqual(b.last("wallet"), [0]);
  db.exec("DROP TRIGGER fail_pay");
  b.call("hit", 1);
  assert.deepEqual(b.last("wallet"), [8]);
  a.leave();
  b.leave();
  tick(5000);
  restart();
  const again = room();
  const rival = again.join("b");
  assert.deepEqual(rival.last("attr"), [1, 1, -2]);
  assert.equal(rival.last("entity")[4], 0);
  assert.deepEqual(rival.last("wallet"), [8]);
  assert.throws(() => rival.call("spawn", 2, 0, 0, 1, 1, 777));
  assert.throws(() => rival.call("timer", 3, 2, 7));
  again.join("a").call("timer", 3, 2, 7);
  assert.equal(room(9).join("b").last("entity"), undefined);
  assert.deepEqual(room(8, 2).join("b").last("wallet"), [0]);
  restart("2");
  assert.equal(room().join("a").last("entity"), undefined);
  assert.deepEqual(room().join("b").last("wallet"), [0]);
});

test("a configured builder can initialize from any seat and cannot replace a saved builder", t => {
  const {db, room, restart} = setup(t, true);
  for (const owner of ["", "bad name", "x".repeat(65), 5]) {
    assert.throws(() => createWorld({db, work: "1", owner}));
  }
  restart("1", "builder");
  const lobby = room();
  const host = lobby.join("other"), guest = lobby.join("");
  assert.throws(() => host.call("arena", 20, 15, 3, 2));
  assert.throws(() => host.call("hero", 3, 2));
  assert.throws(() => guest.call("timer", 1, 1, 1));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM party_worlds").get().n, 0);
  const builder = lobby.join("builder");
  builder.call("arena", 20, 15, 3, 2);
  host.call("hero", 3, 2);
  assert.throws(() => host.call("spawn", 1, 4, 2, 1, 5, 9));
  restart("1", "other");
  const old = room();
  assert.throws(() => old.join("other").call("timer", 1, 1, 1));
  old.join("builder").call("timer", 1, 1, 1);
  const next = room(8, 2);
  assert.throws(() => next.join("builder").call("timer", 1, 1, 1));
  next.join("other").call("timer", 1, 1, 1);
  restart();
  const fresh = room(9);
  const founder = fresh.join("host");
  assert.throws(() => fresh.join("builder").call("timer", 1, 1, 1));
  founder.call("timer", 1, 1, 1);
});

test("radius two patrol faces the direction of travel through both turns and back home", t => {
  const {room, tick} = setup(t);
  const a = room().join("a");
  a.call("spawn", 1, 5, 2, 1, 0, 0);
  a.call("patrol", 1, 2, 1);
  for (const [x, dir] of [[6, 6], [7, 6], [6, 4], [5, 4], [4, 4], [3, 4], [4, 6], [5, 6]]) {
    tick(1000);
    assert.deepEqual(a.last("entity", 1).slice(1, 4), [x, 2, dir]);
  }
});

test("a play grant cannot initialize a world; each room has a transactional version quota", t => {
  const {db, room, restart} = setup(t, true);
  const init = {init: true};
  const play = {init: false};
  const build = p => p.call("spawn", 1, 5, 2, 1, 2, 7);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM party_worlds").get().n;
  for (const roomVersions of [0, -1, 1.5, 129, "3"]) {
    assert.throws(() => createWorld({db, work: "1", roomVersions}));
  }
  restart("1", "a");
  for (let rules = 1; rules <= 4; rules++) {
    const r = room(8, rules);
    assert.throws(() => build(r.join("a", 5, play)));
    assert.throws(() => build(r.join("a", 5, {init: true, expires: 100000})));
    assert.throws(() => build(r.join("a", 5, {init: true, rules: rules + 1})));
    assert.throws(() => build(r.join("b", 5, init)));
    assert.equal(count(), rules - 1);
    build(r.join("a", 5, init));
    r.join("b", 5, play).call("hero", 4, 2);
  }
  assert.throws(() => build(room(8, 5).join("a", 5, init)));
  assert.equal(count(), 4);
  restart("1", "a", 1);
  // Lowering the limit does not disable previously admitted versions.
  room(8, 4).join("a", 5, play).call("attr", 1, 1, 2);
  build(room(9).join("a", 5, init));
  assert.throws(() => build(room(9, 2).join("a", 5, init)));
  assert.equal(count(), 5);
  for (let id = 10; id < 133; id++) build(room(id).join("a", 5, init));
  assert.equal(count(), 128);
  assert.throws(() => build(room(133).join("a", 5, init)));
  restart("2", "a");
  build(room(8, 5).join("a", 5, init));
  assert.equal(count(), 129);
});

test("sleep and restart skip idle transactions and wake once with exact revisions and no duplicate events", t => {
  const {room, tick, db, restart} = setup(t, true);
  const a = room().join("a");
  a.call("spawn", 1, 5, 2, 1, 5, 7);
  a.call("patrol", 1, 2, 1);
  a.call("timer", 3, 1, -2);
  a.call("hero", 4, 2);
  a.call("hit", 1);
  a.leave();
  const read = () => db.prepare("SELECT generation,due,body FROM party_worlds").get();
  let seconds = 0;
  for (const interval of [60, 3600, 604800, 86400 * 365]) {
    const before = read();
    tick(interval * 500);
    restart();
    tick(interval * 500);
    seconds += interval;
    assert.deepEqual(read(), before);
    const r = room();
    const back = r.join("a");
    const after = read();
    assert.equal(after.generation, before.generation + 1);
    assert.equal(after.due, 100000 + (seconds + 1) * 1000);
    assert.deepEqual(back.p.inbox.map(m => m.name), ["entity", "clock", "wallet"]);
    assert.deepEqual(back.last("clock"), [3, Math.max(-999999, -2 * seconds), Math.min(999999, seconds)]);
    assert.deepEqual(back.last("wallet"), [7]);
    const revision = (2 + 1 + seconds - 5) % 999999 + 1;
    // All additional intervals are multiples of the eight-step patrol cycle.
    assert.deepEqual(back.last("entity", 1), [1, 4, 2, 6, 1, revision]);
    assert.equal(JSON.parse(after.body).entities[0].at, after.due);
    const second = r.join("b");
    assert.deepEqual(second.last("entity", 1), back.last("entity", 1));
    assert.deepEqual(second.last("wallet"), [0]);
    tick(-500);
    tick(500);
    assert.equal(back.p.inbox.length, 3);
    assert.equal(second.p.inbox.length, 3);
    assert.deepEqual(read(), after);
    second.leave();
    back.leave();
  }
});

test("active worlds checkpoint derived progress together and flush on leave, closing or durable mutation", t => {
  const {room, tick, db, restart} = setup(t, true);
  const read = () => db.prepare("SELECT generation,due,body FROM party_worlds").get();
  const r = room();
  const a = r.join("a");
  a.call("timer", 3, 1, 5);
  a.call("spawn", 1, 5, 2, 1, 1, 9);
  a.call("patrol", 1, 2, 1);
  const start = read();
  for (let n = 0; n < 59; n++) tick(1000);
  assert.deepEqual(a.last("clock"), [3, 295, 59]);
  assert.equal(a.last("entity", 1)[5], 61);
  assert.deepEqual(read(), start);
  tick(1000, false);
  const b = r.join("b");
  assert.deepEqual(b.p.inbox.map(m => m.name), ["entity", "clock", "wallet"]);
  assert.deepEqual(a.last("clock"), b.last("clock"));
  assert.deepEqual(a.last("entity", 1), b.last("entity", 1));
  assert.equal(read().generation, start.generation + 1);
  tick(1000);
  a.call("attr", 1, 1, 3);
  assert.equal(JSON.parse(read().body).clocks[0].count, 61);
  tick(1000);
  b.leave();
  assert.equal(read().generation, start.generation + 2);
  a.leave();
  assert.equal(read().generation, start.generation + 3);
  assert.equal(JSON.parse(read().body).clocks[0].count, 62);
  room().join("a");
  tick(1000);
  restart();
  assert.equal(JSON.parse(read().body).clocks[0].count, 63);
  const back = room().join("a");
  back.call("timer", 3, 0, 0);
  back.call("patrol", 1, 0, 0);
  tick(86400000);
  assert.deepEqual(back.last("clock"), [3, 0, 0]);
  assert.equal(back.last("entity", 1)[1], 5);
});

test("active scheduler restarts after the last participant leaves", {timeout: 5000}, async t => {
  const {room, tick} = setup(t, true);
  const a = room().join("a");
  a.call("timer", 3, 1, 5);
  a.leave();
  const b = room().join("b");
  tick(4000, false);
  const deadline = Date.now() + 3000;
  while (!b.last("clock")[1] && Date.now() < deadline) await wait(50);
  assert.deepEqual(b.last("clock"), [3, 20, 4]);
});

test("bounded, validated rules; entity IDs and clocks can be reused in a different zone", t => {
  const {room, tick} = setup(t);
  const {join, r} = room();
  const a = join("a");
  assert.equal(a.call("unsupported", 17), null);
  assert.throws(() => a.call("spawn", -4, 1, 2, 3, 4, 5));
  assert.throws(() => a.call("spawn", 4, 1, 2, 3, -1, 5));
  assert.throws(() => a.call("spawn", 4, 1, 2, 3, 0, 2.2));
  assert.throws(() => a.call("timer", 123, 1, 2, 3));
  assert.throws(() => a.call("timer", 123, 604801, 2));
  a.call("spawn", 4, 1, 2, 3, 0, 5);
  for (let n = 1; n <= 16; n++) a.call("attr", 4, n, 7);
  assert.throws(() => a.call("attr", 4, 17, 7));
  a.call("attr", 4, 4, 0);
  a.call("attr", 4, 17, 7);
  a.call("timer", 7, 1, -7);
  tick(1100);
  a.zone(7);
  a.call("spawn", 4, 5, 2, 2, 0, 5);
  a.call("timer", 7, 1, 11);
  tick(2000);
  assert.deepEqual(a.last("clock"), [7, 22, 2]);
  assert.equal(a.last("entity", 4)[1], 5);
  a.zone(5);
  assert.equal(a.last("entity", 4)[1], 1);
  assert.deepEqual(a.last("clock"), [7, -21, 3]);
  a.call("hero", 0, 0);
  assert.equal(a.call("step", 0, 1)[2], 1);
  tick(40);
  r.mode = 1;
  assert.throws(() => a.call("step", 0, 1));
  r.mode = 2;
  assert.equal(a.call("step", 0, 1)[2], 2);
});

test("signed personal, team and world chests commit the claim and balance together", t => {
  const {room, restart, db} = setup(t, true);
  const {join} = room();
  const a = join("alice"), b = join("bob"), c = join("carol");
  a.p.team = b.p.team = 3;
  c.p.team = 4;
  a.call("arena", 20, 15, 0, 0);
  for (const scope of [0, 1, 2]) a.call("chest", scope + 1, 1, 0, scope, 10);
  assert.throws(() => b.call("loot", 1));
  for (const user of [a, b, c]) user.call("hero", 0, 0);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON party_balances BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.throws(() => a.call("loot", 1));
  db.exec("DROP TRIGGER fail");
  assert.deepEqual(a.call("opened", 1), [0]);
  assert.deepEqual(a.call("loot", 1), [1, 10]);
  assert.deepEqual(b.call("loot", 1), [0, 0]);
  assert.deepEqual(a.call("loot", 2), [1, 20]);
  assert.deepEqual(b.call("loot", 2), [1, 10]);
  assert.deepEqual(a.call("loot", 3), [1, 30]);
  assert.deepEqual(b.call("loot", 3), [0, 10]);
  assert.deepEqual(c.call("loot", 3), [1, 10]);
  restart();
  const back = room().join("alice");
  back.p.team = 3;
  back.call("hero", 0, 0);
  for (const id of [1, 2, 3]) assert.deepEqual(back.call("loot", id), [0, 30]);
});
