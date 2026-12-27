import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createReadBudget, makeAsyncPlay} from "./netplay-party-async.mjs";
import {createRecords} from "./netplay-party-records.mjs";

function setup(t, work = "42", path = ":memory:") {
  const db = new DatabaseSync(path);
  let now = 0;
  const records = createRecords({db, work, clock: () => now});
  const close = () => { records.close(); if (db.isOpen) db.close(); };
  t.after(close);
  function use(account) {
    const peer = {account, grant: {records: true}};
    const send = (op, ...args) => records.command(peer, op, args);
    return Object.assign(send, {peer, leave: () => records.leave(peer)});
  }
  return {use, db, close, tick: (ms = 32000) => { now += ms; }};
}

function trace(offset, count) {
  return Array.from({length: count}, (_, i) => [(i + offset) * 60, -2147483648, 2147483647, i % 10]).flat();
}
function run(send, course = 1, n = 1) {
  for (let i = 0; i < n; i += 40) {
    const count = Math.min(n - i, 40);
    assert.deepEqual(send("ghost chunk", course, 4, n, i, ...trace(i, count)), [1, i + count]);
  }
  const [status, id] = send("ghost publish", course, 4, n);
  assert.equal(status, 1);
  return id;
}

test("dedicated record scope needs an explicit grant, permitted account and bounded shapes", t => {
  const {use} = setup(t);
  for (const key of ["", null, 9, "u/1", "a".repeat(65)]) {
    assert.deepEqual(use(key)("rank mine", 7, 1), [-4]);
  }
  const p = use("player");
  for (const grant of [undefined, {}, {records: 1}, {init: true, rules: 4}]) {
    p.peer.grant = grant;
    assert.deepEqual(p("ghost find", 1, 4, 0), [-4]);
  }
  p.peer.grant = {records: true};
  p.peer.role = 1;
  assert.deepEqual(p("notes post", 7, 1, 2, 3, 4), [-4]);
  p.peer.role = 0;
  assert.deepEqual(p("constructor"), [-3]);
  for (const [op, ...args] of [
    ["notes post", 1, 1, 0, 0, 0], ["notes post", 1, 1, 1, 10000, 0], ["notes read", 0, 1, 0],
    ["notes words", 5, 1, "2"], ["rank mine", 1], ["rank submit", 1, -1, 2],
    ["rank submit", 1, 1, 2147483648], ["rank read", 1, 1, 1025], ["ghost find", 2, 1, -1],
    ["ghost chunk", 7, 1, 1, 0, 1, 0, 0, 0], ["ghost chunk", 7, 1, 1, 0, 0, 0, 0, 10],
    ["ghost chunk", 7, 1, 3601, 0, ...trace(0, 40)], ["ghost chunk", 7, 1, 2, 0, ...trace(0, 1)],
    ["ghost chunk", 7, 1, 41, 0, ...trace(0, 41)], ["ghost load", 2, 1, 8, 1],
  ]) assert.deepEqual(p(op, ...args), [-5], op);
});

test("notes preserve cursor, recheck visibility between read and words, and respect ownership", t => {
  const {use} = setup(t);
  const a = use("alice"), b = use("bob");
  assert.deepEqual(a("notes post", 11, 1, 4, 2, 3), [1]);
  const [, old] = a("notes read", 11, 1, 0);
  assert.deepEqual(a("notes post", 11, 1, 5, 8, 9), [1]);
  const [, id] = b("notes read", 11, 1, 0);
  assert.deepEqual(b("notes read", 11, 1, id), [1, old, 4]);
  assert.deepEqual(b("notes read", 11, 1, old), [1, 0, 0]);
  assert.deepEqual(b("notes words", 11, 1, id), [1, 8, 9]);
  assert.deepEqual(b("notes words", 11, 2, id), [-1]);
  assert.deepEqual(b("notes words", 12, 1, id), [-1]);
  assert.deepEqual(b("notes erase", 11, 1, id), [-4]);
  assert.deepEqual(a("notes flag", 11, 1, id), [-4]);
  assert.deepEqual(b("notes flag", 11, 1, id), [1]);
  assert.deepEqual(use("bob")("notes flag", 11, 1, id), [-4]);
  assert.deepEqual(b("notes words", 11, 1, id), [-1]);
  assert.deepEqual(a("notes words", 11, 1, id), [1, 8, 9]);
  for (const name of ["carol", "dan"]) assert.deepEqual(use(name)("notes flag", 11, 1, id), [1]);
  assert.deepEqual(a("notes words", 11, 1, id), [-1]);
  assert.deepEqual(a("notes read", 11, 1, 0), [1, old, 4]);
  assert.deepEqual(a("notes erase", 11, 1, id), [1]);
  assert.deepEqual(a("notes erase", 11, 1, old), [1]);
  assert.deepEqual(a("notes read", 11, 1, 0), [1, 0, 0]);
});

test("season, board and personal bests are independent; tie goes to the first to reach that score", t => {
  const {use} = setup(t);
  const a = use("alice"), b = use("bob");
  assert.deepEqual(a("rank submit", 9, 1, -10), [1, -10, 1]);
  assert.deepEqual(b("rank submit", 9, 1, 42), [1, 42, 1]);
  assert.deepEqual(a("rank submit", 9, 1, 42), [1, 42, 2]);
  assert.deepEqual(b("rank submit", 9, 1, 42), [1, 42, 1]);
  assert.deepEqual(a("rank submit", 9, 1, -22), [1, 42, 2]);
  assert.deepEqual(b("rank read", 9, 1, 2), [1, 1, 42]);
  assert.deepEqual(b("rank read", 9, 2, 2), [1, 0, 0]);
  assert.deepEqual(a("rank mine", 10, 1), [1, 0, 0, 0]);
  assert.deepEqual(a("rank mine", 9, 1), [1, 1, 42, 2]);
  assert.deepEqual(a("rank submit", 9, 1, 43), [1, 43, 1]);
  assert.deepEqual(b("rank mine", 9, 1), [1, 1, 42, 2]);
});

test("incomplete uploads never publish, and offsets, counts, identities and order cannot be mixed", t => {
  const {use, db} = setup(t);
  const a = use("alice"), b = use("alice");
  assert.deepEqual(a("ghost chunk", 1, 4, 41, 0, ...trace(0, 40)), [1, 40]);
  assert.deepEqual(a("ghost publish", 1, 4, 41), [-6]);
  assert.deepEqual(a("ghost publish", 1, 4, 40), [-6]);
  assert.deepEqual(a("ghost find", 1, 4, 0), [1, 0, 0]);
  const tail = trace(40, 1);
  for (const [send, course, version] of [[b, 1, 4], [a, 2, 4], [a, 1, 5]]) {
    assert.deepEqual(send("ghost chunk", course, version, 41, 40, ...tail), [-6]);
  }
  assert.deepEqual(a("ghost chunk", 1, 4, 41, 40, ...trace(39, 1)), [-5]);
  assert.deepEqual(a("ghost chunk", 1, 4, 41, 40, ...trace(3600, 1)), [-5]);
  assert.deepEqual(a("ghost chunk", 1, 4, 41, 40, ...tail), [1, 41]);
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON party_ghosts BEGIN SELECT RAISE(ABORT, 'stop'); END");
  assert.throws(() => a("ghost publish", 1, 4, 41), /stop/);
  assert.equal(db.isTransaction, false);
  db.exec("DROP TRIGGER stop");
  const [, id] = a("ghost publish", 1, 4, 41);
  assert.deepEqual(a("ghost publish", 1, 4, 41), [-6]);
  assert.deepEqual(b("ghost load", 2, 4, id, 0), [-1]);
  assert.deepEqual(b("ghost load", 1, 5, id, 0), [-1]);
  assert.deepEqual(b("ghost load", 1, 4, id, 0), [1, 41, 2400, ...trace(0, 40)]);
  assert.deepEqual(a("ghost load", 1, 4, id, 40), [-6]);
  for (let i = 0; i < 4; i++) run(a);
  assert.deepEqual(b("ghost load", 1, 4, id, 40), [1, 41, 2400, ...tail]);
  assert.deepEqual(a("ghost load", 1, 4, id, 0), [-1]);
  assert.deepEqual(a("ghost chunk", 1, 4, 1, 0, ...trace(0, 1)), [1, 1]);
  a.leave();
  assert.deepEqual(a("ghost publish", 1, 4, 1), [-6]);
});

test("all three families persist across restarts and stay isolated from v1 scopes and other works", t => {
  const dir = mkdtempSync(join(tmpdir(), "kai-records-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, "game.db");
  const first = setup(t, "51", path), a = first.use("alice");
  a("notes post", 1, 4, 5, 6, 7);
  const [, note] = a("notes read", 1, 4, 0);
  a("rank submit", 1, 4, 55);
  const id = run(a, 1, 3600);
  first.close();
  const second = setup(t, "51", path), b = second.use("bob");
  assert.deepEqual(b("notes words", 1, 4, note), [1, 6, 7]);
  assert.deepEqual(b("rank read", 1, 4, 1), [1, 1, 55]);
  assert.deepEqual(b("ghost find", 1, 4, 0), [1, id, 215940]);
  for (let i = 0; i < 3600; i += 40) {
    assert.deepEqual(b("ghost load", 1, 4, id, i), [1, 3600, 215940, ...trace(i, 40)]);
  }
  const other = setup(t, "52", path).use("alice");
  assert.deepEqual(other("notes words", 1, 4, note), [-1]);
  assert.deepEqual(other("rank read", 1, 4, 1), [1, 0, 0]);
  assert.deepEqual(other("ghost load", 1, 4, id, 0), [-1]);
  const legacy = makeAsyncPlay(second.db, "51");
  const old = (name, ...args) => legacy.command({mode: 2, id: 1, rules: 4}, {account: "alice", zone: 1}, name, args);
  assert.deepEqual(old("notes", 0), []);
  assert.deepEqual(old("rank", 1, 1), []);
  assert.deepEqual(old("point", id, 0), [-1]);
  old("post", 2, 10, 11);
  assert.deepEqual(b("notes read", 1, 4, 0), [1, note, 5]);
  legacy.close();
});

test("a writer cannot avoid per-account limits by changing boards, sockets, seasons or courses", t => {
  const {use, tick} = setup(t);
  for (let i = 0; i < 16; i++) assert.deepEqual(use("a")("notes post", 1, 1, 1, 0, 0), [1]);
  assert.deepEqual(use("a")("notes post", 1, 1, 1, 0, 0), [-10]);
  for (let i = 0; i < 15; i++) assert.deepEqual(use("a")("rank submit", 1, 1, i), [1, i, 1]);
  assert.deepEqual(use("a")("rank submit", 1, 1, 15), [-10]);
  tick();
  const b = use("b");
  for (let i = 0; i < 128; i++) {
    if (i % 32 === 0) tick();
    assert.deepEqual(b("rank submit", 8, i, 10), [1, 10, 1]);
  }
  tick();
  assert.deepEqual(b("rank submit", 2, 0, 10), [-10]);
  assert.deepEqual(b("rank submit", 8, 0, 11), [1, 11, 1]);
  const c = use("c");
  for (let i = 1; i <= 16; i++) run(c, i);
  tick();
  c("ghost chunk", 17, 4, 1, 0, ...trace(0, 1));
  assert.deepEqual(c("ghost publish", 17, 4, 1), [-10]);
  assert.deepEqual(c("ghost find", 17, 4, 0), [1, 0, 0]);
});

test("read tokens follow an account across sockets and selectors, before any SQLite access", t => {
  const {use, db, tick} = setup(t);
  for (let i = 0; i < 14; i++) {
    const s = use("alice");
    assert.equal(s("rank read", 1 + i, i, 1024)[0], 1);
    s.leave();
  }
  const s = use("alice");
  // 8 points remain. Increasing offsets cost more, and even a miss touched SQLite.
  assert.equal(s("rank read", 2, 1, 257)[0], 1);
  assert.equal(s("rank read", 2, 1, 513)[0], 1);
  assert.equal(s("rank read", 2, 1, 256)[0], 1);
  assert.equal(s("ghost find", 1, 1, 0)[0], 1);
  assert.deepEqual(s("notes words", 1, 1, 1), [-1]);
  for (let i = 0; i < 1024; i++) assert.deepEqual(use("alice")("notes read", 1, i, 0), [-10]);
  // An overloaded reader cannot drain another reader's allowance or the write budget.
  assert.equal(use("bob")("notes read", 1, 0, 0)[0], 1);
  assert.deepEqual(s("rank submit", 9, 1, 7), [1, 7, 1]);
  tick(1000);
  for (let i = 0; i < 6; i++) assert.deepEqual(s("rank mine", 9, 1), [1, 1, 7, 1]);
  db.close(); // An accidental query here would throw, even for an empty result.
  for (const args of [
    ["rank mine", 2, 1], ["rank read", 2, 1, 1], ["notes read", 1, 2, 0],
    ["notes words", 3, 1, 5], ["ghost find", 2, 4, 0], ["ghost load", 5, 4, 1, 0],
  ]) assert.deepEqual(use("alice")(...args), [-10]);
  assert.deepEqual(s("rank read", 2, 1, 1025), [-5]);
});

test("record service bounds aggregate database reads and refills without consuming blocked accounts", t => {
  const {use, tick} = setup(t);
  const burst = s => {
    for (let i = 0; i < 16; i++) assert.equal(s("notes read", 1, i, 0)[0], 1);
  };
  for (let i = 0; i < 32; i++) burst(use("player" + i));
  const s = use("other");
  for (let i = 0; i < 128; i++) assert.deepEqual(s("rank mine", i + 1, 0), [-10]);
  tick(250); // 256 new pool tokens
  for (const name of ["other", "next", "new", "last"]) burst(use(name));
  assert.deepEqual(use("fresh")("ghost find", 7, 1, 0), [-10]);
  tick(-250);
  assert.deepEqual(s("rank read", 1, 0, 1), [-10]);
  tick(250);
  assert.deepEqual(use("fresh")("rank read", 1, 0, 1), [-10]);
});

test("cached ghost pages finish after the SQL budget is spent, without reloading the BLOB", t => {
  const {use, db} = setup(t);
  const s = use("player");
  const id = run(s, 1, 3600);
  assert.equal(s("ghost load", 1, 4, id, 0)[0], 1);
  for (let i = 0; i < 15; i++) assert.deepEqual(s("ghost load", 1, 4, id + 1, 0), [-1]);
  db.close();
  assert.deepEqual(s("ghost load", 1, 4, id, 0), [-10]);
  for (let i = 40; i < 3600; i += 40) {
    assert.deepEqual(s("ghost load", 1, 4, id, i), [1, 3600, 215940, ...trace(i, 40)]);
  }
  assert.deepEqual(s("ghost load", 1, 4, id, 40), [-6]);
});

test("account churn never evicts a still-depleted read bucket", t => {
  const {use, tick} = setup(t);
  const s = use("first");
  for (let i = 0; i < 16; i++) assert.equal(s("notes read", 1, 1, 0)[0], 1);
  for (let i = 1; i < 4096; i++) {
    if (i === 1985) tick(2100);
    if (i === 4033) tick(100);
    assert.equal(use("actor" + i)("ghost find", 1, 1, 0)[0], 1);
  }
  assert.deepEqual(use("new")("ghost find", 1, 1, 0), [-10]);
  tick(500);
  assert.equal(use("new")("ghost find", 1, 1, 0)[0], 1);
});

test("old party queries and v2 use the same service and account budget, with cached playback exempt", t => {
  const db = new DatabaseSync(":memory:");
  const clock = () => 0;
  const chargeRead = createReadBudget(clock);
  const legacy = makeAsyncPlay(db, "31", clock, chargeRead);
  const records = createRecords({db, work:"31", clock, chargeRead});
  t.after(() => { legacy.close(); records.close(); if (db.isOpen) db.close(); });
  const room = {id: 3, rules: 1, mode: 2};
  const reader = {account: "reader", zone: 2, grant: {records: true}};
  const prior = (name, ...args) => legacy.command(room, reader, name, args);
  prior("record", 1);
  prior("sample", 0, 2, 3, 4);
  const [id] = prior("publish");
  assert.deepEqual(prior("point", id, 0), [0, 2, 3, 4]);
  for (let i = 0; i < 14; i++) assert.deepEqual(prior("rank", 1, 1024), []);
  assert.deepEqual(records.command(reader, "rank mine", [7, 2]), [1, 0, 0, 0]);
  assert.deepEqual(records.command({...reader, account: "visitor"}, "rank read", [7, 2, 1]), [1, 0, 0]);
  db.close(); // A new SQL statement after exhaustion would throw.
  assert.deepEqual(prior("point", id, 0), [0, 2, 3, 4]);
  assert.equal(prior("point", id + 1, 0), -10);
  assert.equal(prior("notes", 0), -10);
  assert.equal(prior("ghost", 1, 0), -10);
  assert.equal(prior("rank", 1, 1), -10);
  assert.deepEqual(records.command({...reader}, "ghost find", [4, 2, 0]), [-10]);
});
