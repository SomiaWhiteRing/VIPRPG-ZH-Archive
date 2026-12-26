import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import {makeAsyncPlay} from "./netplay-party-async.mjs";

const room = {mode: 2, id: 543, rules: 8};
function use(store, account, scope = room, zone = 17) {
  const p = {account, zone, role: 0};
  const send = (name, ...args) => store.command(scope, p, name, args);
  return Object.assign(send, {p, leave: () => store.leave(scope, p)});
}
function setup(t, path = ":memory:", work = "51") {
  let now = 0;
  const db = new DatabaseSync(path);
  const store = makeAsyncPlay(db, work, () => now);
  const close = () => {
    store.close();
    if (db.isOpen) db.close();
  };
  t.after(close);
  return {db, store, close, tick: ms => { now += ms; }};
}
function directory(t) {
  const path = mkdtempSync(join(tmpdir(), "party-async-"));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return join(path, "world.sqlite");
}
function publish(send, x, course = 7) {
  send("record", course);
  send("sample", 0, x, 1, 2);
  send("sample", 15, x + 3, -3, 4);
  return send("publish");
}

test("offline author and later reader exchange all three game records across restart", t => {
  const path = directory(t);
  const first = setup(t, path);
  const a = use(first.store, "alice");
  const [note] = a("post", 5, 27, 0);
  const [score] = a("score", 8, 123);
  const [run] = publish(a, 24);
  a.leave();
  first.close();
  const second = setup(t, path);
  const b = use(second.store, "bob");
  assert.deepEqual(b("notes", 0), [note, 5, 27, 0, 0]);
  assert.deepEqual(b("rank", 8, 1), [score, 123, 0]);
  assert.deepEqual(b("ghost", 7, 0), [run, 15, 2, 0]);
  assert.deepEqual(b("point", run, 14), [0, 24, 1, 2]);
  assert.deepEqual(b("point", run, 15), [15, 27, -3, 4]);
  assert.deepEqual(b("point", run, 16), [-1]);
  const rejoined = use(second.store, "alice");
  assert.deepEqual(rejoined("notes", 0), [note, 5, 27, 0, 1]);
  assert.deepEqual(rejoined("rank", 8, 1), [score, 123, 1]);
  assert.deepEqual(rejoined("ghost", 7, 0), [run, 15, 2, 1]);
});

test("work, room, rules version and zone boundaries apply even to direct IDs", t => {
  const path = directory(t);
  const {store} = setup(t, path);
  const a = use(store, "alice");
  const [note] = a("post", 2, 4, 9);
  const [run] = publish(a, 98);
  a("score", 1, 100);
  for (const b of [
    use(store, "alice", {...room, id: 544}), use(store, "alice", {...room, rules: 9}),
    use(store, "alice", room, 18), use(setup(t, path, "52").store, "alice"),
  ]) {
    assert.deepEqual(b("notes", 0), []);
    assert.deepEqual(b("erase", note), [0]);
    assert.deepEqual(b("rank", 1, 1), []);
    assert.deepEqual(b("ghost", 7, 0), []);
    assert.deepEqual(b("point", run, 0), [-1]);
  }
  assert.equal(a("notes", 0)[0], note);
  assert.equal(a("point", run, 0)[1], 98);
  a.p.zone = 18;
  assert.deepEqual(a("point", run, 0), [-1]);
});

test("notes use stable cursors, unique reports and author-only deletion", t => {
  const {db, store} = setup(t);
  const a = use(store, "alice"), b = use(store, "bob");
  const [old] = a("post", 1, 0, 0);
  const [id] = a("post", 2, 3, 4);
  assert.equal(b("notes", id)[0], old);
  assert.deepEqual(b("notes", old), []);
  assert.deepEqual(b("erase", id), [0]);
  assert.deepEqual(a("flag", id), [0]);
  assert.deepEqual(b("flag", id), [1]);
  assert.deepEqual(b("flag", id), [0]);
  assert.equal(use(store, "bob")("notes", 0)[0], old);
  assert.equal(use(store, "carol")("notes", 0)[0], id);
  assert.deepEqual(use(store, "carol")("flag", id), [1]);
  assert.equal(use(store, "dan")("notes", 0)[0], id);
  assert.deepEqual(use(store, "dan")("flag", id), [1]);
  assert.equal(use(store, "erin")("notes", 0)[0], old);
  assert.deepEqual(a("erase", id), [1]);
  assert.equal(db.prepare("SELECT count(*) n FROM party_flags").get().n, 0);
  assert.deepEqual(a("erase", id), [0]);
  assert.ok(a("post", 9, 9, 9)[0] > id);
});

test("transactions keep one personal best, deterministic tie order and separate boards", t => {
  const path = directory(t);
  const one = setup(t, path), two = setup(t, path);
  const a = use(one.store, "alice"), b = use(two.store, "bob"), alsoA = use(two.store, "alice");
  const [aId] = a("score", 5, -42);
  const [bId] = b("score", 5, 100);
  assert.deepEqual(a("rank", 5, 1), [bId, 100, 0]);
  assert.deepEqual(alsoA("score", 5, 100), [aId, 100, 1]);
  assert.deepEqual(a("score", 5, -72), [aId, 100, 1]);
  assert.deepEqual(b("rank", 5, 2), [bId, 100, 1]);
  assert.deepEqual(a("rank", 5, 3), []);
  assert.deepEqual(a("rank", 6, 1), []);
  assert.deepEqual(b("score", 5, 101), [bId, 101, 1]);
  assert.deepEqual(a("rank", 5, 2), [aId, 100, 1]);
});

test("ghost uploads are private until commit, one-shot and bound to a session and zone", t => {
  const {db, store} = setup(t);
  const a = use(store, "alice"), b = use(store, "alice");
  assert.throws(() => a("publish"));
  a("record", 9);
  assert.throws(() => a("publish"));
  assert.throws(() => a("sample", 1, 2, 3, 4));
  assert.throws(() => b("sample", 0, 2, 3, 4));
  assert.deepEqual(a("sample", 0, -2147483648, 2147483647, 9), [1]);
  assert.throws(() => a("sample", 0, 0, 0, 1));
  assert.throws(() => a("sample", 216000, 0, 0, 1));
  assert.throws(() => a("sample", 15, 0, 0, 10));
  a.p.zone = 10;
  assert.throws(() => a("sample", 1, 0, 0, 1));
  assert.throws(() => a("publish"));
  a.p.zone = 17;
  a("sample", 215999, -99, 1, 2);
  assert.deepEqual(b("ghost", 9, 0), []);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON party_ghosts BEGIN SELECT RAISE(ABORT, 'failed'); END");
  assert.throws(() => a("publish"), /failed/);
  db.exec("DROP TRIGGER fail");
  const [run, last, samples] = a("publish");
  assert.deepEqual([last, samples], [215999, 2]);
  assert.deepEqual(b("point", run, 0), [0, -2147483648, 2147483647, 9]);
  assert.deepEqual(b("point", run, last), [last, -99, 1, 2]);
  assert.throws(() => a("publish"));
  a("record", 21);
  a("sample", 0, 7, 8, 9);
  a.leave();
  assert.throws(() => a("publish"));
  assert.deepEqual(b("ghost", 21, 0), []);
});

test("frame-by-frame playback, cursor paging, retention and cached active readers", t => {
  const {store} = setup(t);
  const a = use(store, "alice"), b = use(store, "bob");
  a("record", 7);
  for (let i = 0; i < 3600; i++) a("sample", i, i, -i, i % 10);
  assert.throws(() => a("sample", 3600, 0, 0, 0), /limit/);
  const [id] = a("publish");
  for (let i = 0; i < 3600; i++) assert.deepEqual(b("point", id, i), [i, i, 0 - i, i % 10]);
  const runs = Array.from({length: 4}, (_, i) => publish(a, i)[0]);
  assert.deepEqual(b("ghost", 7, 0), [runs[3], 15, 2, 0]);
  assert.deepEqual(b("ghost", 7, runs[1]), [runs[0], 15, 2, 0]);
  assert.deepEqual(b("ghost", 7, runs[0]), []);
  assert.deepEqual(b("point", id, 999), [999, 999, -999, 9]);
  assert.deepEqual(use(store, "other")("point", id, 999), [-1]);
  assert.deepEqual(b("point", runs[3], 12), [0, 3, 1, 2]);
});

test("commands enforce a signed player, precise arity and 32-bit ranges", t => {
  const {store} = setup(t);
  const a = use(store, "alice");
  for (const account of ["", "guest/123", undefined, "a".repeat(65)]) {
    assert.throws(() => use(store, account)("notes", 0), /signed/);
  }
  for (const role of [1, 2]) {
    a.p.role = role;
    assert.throws(() => a("notes", 0), /signed/);
  }
  a.p.role = 0;
  assert.throws(() => use(store, "alice", {...room, mode: 0})("post", 1, 0, 0));
  assert.equal(a("not-a-command"), null);
  assert.equal(a("toString"), null);
  for (const op of [
    ["post", 0, 0, 0], ["post", 12345, 0, 0], ["post", 1, -1, 0], ["post", 9, 0, "8"],
    ["notes", -1], ["rank", 0, 1], ["rank", 1, 0], ["rank", 1, 1025], ["score", 1, 2147483648],
    ["score", 1, 1.5], ["record", 1000000], ["sample", 0, 0, 1, 2, 3], ["point", 1], ["publish", 2],
  ]) assert.throws(() => a(...op));
});

test("per-account caps and write limits survive reconnect and exclude samples", t => {
  const {store, tick} = setup(t);
  const a = use(store, "alice"), b = use(store, "alice");
  for (let i = 0; i < 16; i++) a("post", 1, i, 0);
  assert.throws(() => b("post", 1, 17, 0), /limit/);
  assert.deepEqual(a("erase", 1), [1]);
  assert.equal(b("post", 1, 17, 0)[0], 17);
  for (let i = 0; i < 13; i++) a("score", 1, i);
  assert.throws(() => b("record", 1), /limit/);
  tick(1000);
  b("record", 1);
  b("sample", 0, 1, 1, 2);
  assert.throws(() => b("publish"), /limit/);
  tick(1000);
  assert.deepEqual(b("publish").slice(1), [0, 1]);
});
