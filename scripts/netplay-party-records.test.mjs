import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {makeAsyncPlay} from "./netplay-party-async.mjs";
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
  return {use, db, close, tick: () => { now += 32000; }};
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
