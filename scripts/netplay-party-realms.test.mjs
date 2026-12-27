import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createRealms } from "./netplay-party-realms.mjs";
import { createWorld } from "./netplay-party-world.mjs";

function setup(t, {persistent = true, roomVersions = 4, limit = 32} = {}) {
  let now = 100000, service;
  const db = persistent ? new DatabaseSync(":memory:") : undefined;
  const clock = () => now;
  const old = db && createWorld({db, work: "1", clock, roomVersions});
  const emit = (p, name, packet) => {
    assert.equal(name, "realm");
    assert.ok(Buffer.byteLength(JSON.stringify({op: "update", name, values: packet})) < 8192);
    p.inbox.push(structuredClone(packet));
  };
  function restart(work = "1") {
    service?.close();
    service = createRealms({db, work, owner: "author", roomVersions, clock, limit, emit});
  }
  restart();
  t.after(() => { service.close(); old?.close(); db?.close(); });
  function peer(account = "author", id = 752, rules = 1, team = 0) {
    const p = {account, id, team, inbox: [],
      grant: persistent ? {init: account === "author", rules, expires: now + 600000} : undefined};
    const call = (name, ...args) => service.command(p, name, args);
    function ok(name, ...args) {
      const [status, ...result] = call(name, ...args);
      assert.equal(status, 1, name + " " + args);
      return result;
    }
    function row(type, target) {
      for (let i = p.inbox.length - 1; i >= 0; --i) {
        const [kind, info, actor, , page] = p.inbox[i];
        const rows = kind === 0 ? page : kind === 1 ? info : actor ? [actor] : [];
        const result = rows.find(r => r[0] === type && r[1] === target);
        if (result) return result;
        if (kind === 0 && actor === 0) return;
      }
    }
    const meta = () => p.inbox.findLast(p => p[0] === 0 || p[0] === 2)[1];
    const enter = (zone = 7) => ok(persistent ? "world enter" : "world visit", id, rules, zone);
    const build = (cap = 16, zoneCap = 8) => {
      ok(persistent ? "build start" : "build temp", id, rules, cap);
      ok("build zone", 7, zoneCap);
      ok("build arena", 20, 15, 3, 2);
    };
    return {p, call, ok, meta, row, enter, build, disconnect() { service.leave(p); }};
  }
  return {db, peer, restart, tick(ms) { now += ms; service.tick(now); }};
}

test("private author drafts, scoped tickets, valid declarations and versioned immutable publication", t => {
  const {peer, db, tick} = setup(t);
  const a = peer(), b = peer("bob");
  assert.deepEqual(b.call("build start", 752, 1, 16), [-4]);
  assert.deepEqual(a.call("build start", 753, 1, 16), [-4]);
  assert.deepEqual(a.call("build start", 752, 3, 16), [-4]);
  assert.deepEqual(a.call("build start", 752, 1, 513), [-5]);
  a.p.grant.expires = 101000;
  a.build();
  assert.deepEqual(b.call("world enter", 752, 1, 7), [-1]);
  assert.deepEqual(b.call("build publish"), [-6]);
  assert.deepEqual(b.call("build spawn", 1, 4, 2, 1, 5), [-6]);
  assert.deepEqual(a.call("build spawn", 1, 20, 2, 1, 5), [-5]);
  assert.deepEqual(a.call("build zone", 8, 17), [-5]);
  assert.deepEqual(a.call("build spawn", 1, 4, 2, 1, -1), [-5]);
  assert.deepEqual(a.call("build spawn", 1, 4, 2, 1), [-5]);
  assert.deepEqual(a.call("build prize", 1, 10), [-1]);
  a.ok("build spawn", 1, 4, 2, 1, 5);
  assert.deepEqual(a.call("build patrol", 1, 5, 1), [-5]);
  tick(1000);
  assert.deepEqual(a.call("build publish"), [-4]);
  a.ok("build cancel");
  const fresh = peer();
  fresh.build();
  fresh.ok("build publish");
  fresh.build();
  fresh.ok("build publish");
  fresh.build(17);
  assert.deepEqual(fresh.call("build publish"), [-8]);
  fresh.disconnect();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM kai_realms").get().n, 1);
  assert.deepEqual(b.call("world enter", 753, 1, 7), [-4]);
  assert.deepEqual(b.call("world enter", 752, 2, 7), [-4]);
  assert.deepEqual(b.call("world enter", 752, 1, 3), [-1]);
  assert.deepEqual(peer("").call("world enter", 752, 1, 7), [-4]);
  b.enter();
  assert.deepEqual(peer("bob").call("world enter", 752, 1, 7), [-2]);
});

test("old and new worlds retain separate keys but share the per-room version quota", t => {
  const {db, peer, restart} = setup(t, {roomVersions: 2});
  const old = db.prepare("INSERT INTO party_worlds VALUES ('1',752,?,1,0,'{}')");
  old.run(1);
  const a = peer();
  a.build();
  a.ok("build publish");
  assert.throws(() => old.run(2), /full/);
  const v2 = peer("author", 752, 2);
  v2.build();
  assert.deepEqual(v2.call("build publish"), [-10]);
  restart("2");
  v2.build();
  v2.ok("build publish");
  assert.equal(db.prepare("SELECT body FROM party_worlds").get().body, "{}");
});

test("temporary worlds have a single draft owner, ephemeral claims and a bounded lifetime", t => {
  const {peer, tick} = setup(t, {persistent: false});
  const a = peer(), b = peer("");
  assert.deepEqual(a.call("build start", 752, 1, 16), [-3]);
  a.build();
  assert.deepEqual(b.call("build temp", 752, 1, 16), [-2]);
  assert.deepEqual(a.call("build instance", 7, 4), [-3]);
  assert.deepEqual(a.call("build personal", 1, 4, 2, 5), [-3]);
  assert.deepEqual(a.call("build team", 1, 4, 2, 5), [-3]);
  a.ok("build shared", 1, 4, 2, 5);
  a.ok("build publish");
  tick(59000);
  a.enter();
  b.enter();
  assert.deepEqual(a.ok("world loot", 1), [5, 5]);
  assert.deepEqual(b.ok("world loot", 1), [0, 0]);
  assert.deepEqual(b.call("raid enter", 7), [-3]);
  a.ok("world leave");
  a.enter();
  assert.deepEqual(a.ok("world wallet"), [0]);
  a.disconnect();
  b.disconnect();
  tick(10000);
  assert.deepEqual(b.call("world visit", 752, 1, 7), [-1]);
  a.build();
  a.ok("build publish");
  tick(60000);
  assert.deepEqual(b.call("world visit", 752, 1, 7), [-1]);
});

test("zone moves retain old seats on failure, enforce step pacing and send only local deltas", t => {
  const {peer, tick} = setup(t);
  const a = peer(), b = peer("b"), c = peer("c");
  a.build(3, 2);
  a.ok("build zone", 8, 1);
  a.ok("build arena", 5, 5, 0, 0);
  a.ok("build publish");
  a.enter();
  b.enter();
  c.enter(8);
  assert.deepEqual(a.call("world go", 8), [-2]);
  assert.deepEqual(a.meta().slice(2, 6), [3, 2, 7, 2]);
  assert.deepEqual(c.meta().slice(2, 6), [3, 1, 8, 1]);
  c.p.inbox.length = 0;
  assert.deepEqual(a.ok("world step", -1, 0), [2, 2]);
  assert.deepEqual(a.call("world step", 1, 0), [-4]);
  tick(40);
  assert.deepEqual(a.call("world step", 1, 1), [-5]);
  assert.deepEqual(a.ok("world step", 1, 0), [3, 2]);
  assert.deepEqual(b.row(0, -1), [0, -1, 3, 3, 2, 6, 1]);
  assert.equal(c.p.inbox.length, 0);
  c.disconnect();
  a.ok("world go", 8);
  assert.deepEqual(b.row(0, -1), [0, -1, 0, 0, 0, 0, 0]);
  tick(40);
  assert.deepEqual(a.call("world step", -1, 0), [-4]);
  assert.deepEqual(b.meta().slice(2, 6), [2, 1, 7, 2]);
  b.disconnect();
  for (const zone of [7, 8, 7, 8]) a.ok("world go", zone);
  assert.deepEqual(a.call("world go", 7), [-10]);
  tick(500);
  a.ok("world go", 7);
});

test("hits, funds, claims and world CAS are atomic; patrols catch up after restart without timer writes", t => {
  const {db, peer, restart, tick} = setup(t);
  const a = peer(), b = peer("b");
  a.build();
  a.ok("build spawn", 1, 4, 2, 1, 5);
  a.ok("build prize", 1, 9);
  a.ok("build patrol", 1, 2, 1);
  a.ok("build attr", 1, 1, 99);
  a.ok("build timer", 7, 2, 5);
  a.ok("build key", 88);
  a.ok("build personal", 3, 3, 3, 5);
  a.ok("build publish");
  a.enter();
  b.enter();
  assert.deepEqual(b.row(1, 1), [1, 1, 1, 99]);
  assert.deepEqual(a.call("world cas", 12, 0, 1), [-4]);
  assert.deepEqual(a.ok("world cas", 88, 0, -2), [1, -2]);
  assert.deepEqual(b.ok("world cas", 88, 0, 1), [0, -2]);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON kai_realm_wallets BEGIN SELECT RAISE(ABORT,'busy'); END");
  assert.deepEqual(a.call("world hit", 1), [-10]);
  assert.deepEqual(a.call("world loot", 3), [-10]);
  assert.deepEqual(a.ok("world opened", 3), [0]);
  assert.equal(a.row(0, 1)[6], 1);
  db.exec("DROP TRIGGER fail");
  assert.deepEqual(a.ok("world hit", 1), [0, 9]);
  assert.deepEqual(b.call("world hit", 1), [-4]);
  assert.deepEqual(b.row(0, 1), [0, 1, 2, 4, 2, 2, 0]);
  assert.deepEqual(a.ok("world loot", 3), [5, 14]);
  assert.deepEqual(a.ok("world loot", 3), [0, 14]);
  assert.deepEqual(b.ok("world loot", 3), [5, 5]);
  const writes = () => db.prepare("SELECT total_changes() AS n").get().n;
  const n = writes();
  tick(5000);
  assert.equal(a.row(0, 1)[6], 1);
  tick(1000);
  assert.deepEqual(a.row(0, 1), [0, 1, 4, 5, 2, 6, 1]);
  a.disconnect();
  b.disconnect();
  tick(604800000);
  restart();
  b.enter();
  assert.deepEqual(b.ok("world wallet"), [5]);
  assert.deepEqual(b.ok("world opened", 3), [1]);
  assert.deepEqual(b.ok("world get", 88), [-2]);
  assert.deepEqual(b.row(2, 7), [2, 7, 999999, 302403]);
  assert.deepEqual(b.row(0, 1), [0, 1, 604804, 5, 2, 6, 1]);
  assert.equal(writes(), n);
  restart("2");
  assert.deepEqual(b.call("world enter", 752, 1, 7), [-1]);
});

test("raid identity and progression are isolated; return places, wallets and reward scopes survive instance turnover", t => {
  const {peer, tick, restart} = setup(t);
  const a = peer("author", 752, 1, 3), b = peer("b", 752, 1, 3);
  const c = peer("c", 752, 1, 4), d = peer("d", 752, 1, 0);
  a.build(6, 3);
  a.ok("build personal", 1, 4, 2, 8);
  a.ok("build zone", 8, 2);
  a.ok("build arena", 4, 4, 0, 0);
  a.ok("build instance", 7, 2);
  a.ok("build arena", 20, 15, 0, 0);
  a.ok("build spawn", 1, 1, 0, 1, 0);
  a.ok("build prize", 1, 4);
  a.ok("build personal", 1, 1, 0, 3);
  a.ok("build team", 2, 1, 0, 5);
  a.ok("build shared", 3, 1, 0, 6);
  a.ok("build publish");
  a.enter();
  b.enter();
  c.enter();
  d.enter(8);
  assert.deepEqual(d.call("raid enter", 7), [-4]);
  const [instance] = a.ok("raid enter", 7);
  assert.equal(b.ok("raid enter", 7)[0], instance);
  assert.notEqual(c.ok("raid enter", 7)[0], instance);
  assert.deepEqual(a.meta(), [-1, 3, 4, 2, 7, 2, 3, instance, 1]);
  assert.deepEqual(d.call("world go", 7), [-2]);
  assert.deepEqual(a.call("world leave"), [-6]);
  assert.deepEqual(a.call("world go", 8), [-6]);
  assert.deepEqual(a.ok("raid cas", 1, 0, 2), [1, 2]);
  assert.deepEqual(b.ok("raid get", 1), [2]);
  assert.deepEqual(c.ok("raid get", 1), [0]);
  assert.deepEqual(a.ok("world hit", 1), [0, 4]);
  assert.equal(b.row(0, 1)[6], 0);
  assert.equal(c.row(0, 1)[6], 1);
  assert.deepEqual(a.ok("world loot", 1), [3, 7]);
  assert.deepEqual(a.ok("world loot", 2), [5, 12]);
  assert.deepEqual(b.ok("world loot", 2), [0, 0]);
  assert.deepEqual(b.ok("world loot", 1), [3, 3]);
  assert.deepEqual(c.ok("world loot", 2), [5, 5]);
  assert.deepEqual(c.ok("world loot", 3), [6, 11]);
  assert.deepEqual(a.ok("world loot", 3), [0, 12]);
  a.ok("raid leave");
  b.ok("raid leave");
  assert.deepEqual(a.ok("world loot", 1), [8, 20]);
  assert.deepEqual(a.call("raid get", 1), [-6]);
  tick(9999);
  assert.equal(a.ok("raid enter", 7)[0], instance);
  assert.deepEqual(a.ok("raid get", 1), [2]);
  a.ok("raid leave");
  tick(10000);
  assert.notEqual(a.ok("raid enter", 7)[0], instance);
  assert.deepEqual(a.ok("raid get", 1), [0]);
  assert.deepEqual(a.ok("world loot", 1), [0, 20]);
  assert.deepEqual(a.ok("world loot", 2), [0, 20]);
  assert.deepEqual(a.ok("world loot", 3), [0, 20]);
  restart();
  a.enter();
  a.ok("raid enter", 7);
  assert.deepEqual(a.ok("world wallet"), [20]);
  assert.deepEqual(a.ok("world loot", 2), [0, 20]);
});

test("full snapshots are bounded, joins send a single roster delta and CAS overload is explicit", t => {
  const {peer, tick} = setup(t);
  const a = peer();
  a.build();
  for (let i = 1; i <= 128; i++) {
    a.ok("build spawn", i, 4, 2, 1, 0);
    for (let n = 1; n <= 16; n++) a.ok("build attr", i, n, 999999);
  }
  assert.deepEqual(a.call("build spawn", 129, 4, 2, 1, 0), [-10]);
  assert.deepEqual(a.call("build attr", 1, 17, 2), [-10]);
  a.ok("build key", 1);
  a.ok("build publish");
  a.enter();
  assert.ok(a.p.inbox.length > 1);
  assert.equal(a.p.inbox.flatMap(p => p[4]).length, 2177);
  a.p.inbox.length = 0;
  const b = peer("b");
  b.enter();
  assert.equal(a.p.inbox.length, 1);
  assert.equal(a.p.inbox[0][0], 2);
  for (let i = 0; i < 32; i++) assert.deepEqual(b.ok("world cas", 1, i, i + 1), [1, i + 1]);
  assert.deepEqual(b.call("world cas", 1, 32, 33), [-10]);
  assert.deepEqual(b.ok("world get", 1), [32]);
  tick(63);
  assert.deepEqual(b.ok("world cas", 1, 32, 33), [1, 33]);
});

test("expired drafts and temp rooms release resources without another player", t => {
  const {peer, tick} = setup(t, {persistent: false});
  const a = peer(), b = peer("");
  a.build();
  tick(600001);
  assert.deepEqual(a.call("build publish"), [-6]);
  b.build();
  b.ok("build publish");
  tick(60000);
  assert.deepEqual(a.call("world visit", 752, 1, 7), [-1]);
  a.build();
  a.ok("build publish");
  a.enter();
  a.disconnect();
  tick(9999);
  b.enter();
  b.disconnect();
  tick(10000);
  a.build();
  a.ok("build publish");
});

test("same team cannot overfill a raid, and reconnect does not free an occupied parent place twice", t => {
  const {peer, tick} = setup(t);
  const a = peer("author", 752, 1, 3), b = peer("b", 752, 1, 3);
  a.build(2, 2);
  a.ok("build instance", 4, 1);
  a.ok("build arena", 1, 1, 0, 0);
  a.ok("build publish");
  a.enter();
  b.enter();
  const [id] = a.ok("raid enter", 4);
  assert.deepEqual(b.call("raid enter", 4), [-2]);
  a.disconnect();
  a.disconnect();
  tick(1000);
  a.enter();
  assert.equal(a.ok("raid enter", 4)[0], id);
  a.disconnect();
  b.disconnect();
  tick(10000);
  b.enter();
  assert.notEqual(b.ok("raid enter", 4)[0], id);
});
