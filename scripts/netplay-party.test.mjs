import test from "node:test";
import assert from "node:assert/strict";
import { PartyPool } from "./netplay-party.mjs";

const join = {op: "join", kind: 0, role: 0, mode: 1, min: 2, max: 0, rules: 1};
const ready = {op: "ready", value: 1};
const launch = {op: "launch"};

function harness(t, options = {}) {
  let now = 0;
  const pool = new PartyPool({clock: () => now, ...options});
  const tick = ms => { now += ms; pool.sweep(); };
  function connect(args = {}, account = "guest", id = 7) {
    const socket = new EventTarget();
    const mail = [];
    Object.assign(socket, {
      readyState: 1, bufferedAmount: 0,
      send: text => mail.push(JSON.parse(text)),
      close() { this.readyState = 3; },
    });
    const write = data => socket.dispatchEvent(new MessageEvent("message", {data: JSON.stringify(data)}));
    const drop = () => {
      socket.close();
      socket.dispatchEvent(new Event("close"));
    };
    const latest = op => mail.findLast(packet => packet.op === op);
    pool.connect(id, socket, account);
    write(args.op ? args : {...join, ...args});
    return {write, drop, latest, mail, room: () => latest("room")};
  }
  function play(n = 3) {
    const players = Array.from({length: n}, (_, i) => connect({}, "user-" + i));
    for (const p of players) p.write(ready);
    players[0].write(launch);
    const {match} = players[0].room();
    for (const p of players) p.write({op: "loaded", map: 5, match});
    assert.ok(players.every(p => p.room().phase === 4));
    return {players, match};
  }
  t.after(() => {
    for (const c of [...pool.connections]) pool.disconnect(c, true);
    tick(20000);
    assert.equal(pool.rooms.size, 0);
    assert.equal(pool.bytes, 0);
  });
  return {connect, pool, tick, play};
}

test("admission, capabilities, readiness and host authority are distinct", t => {
  const {connect} = harness(t, {limit: 3});
  assert.equal(connect({kind: 2}).latest("error").error, 1);
  const a = connect({kind: 1});
  assert.equal(connect({kind: 1}).latest("error").error, 2);
  assert.equal(connect({rules: 2}).latest("error").error, 3);
  a.write(ready);
  const b = connect();
  assert.deepEqual(a.room().ready, [0, 0]);
  a.write(launch);
  assert.equal(a.latest("error").error, 6);
  b.write(launch);
  assert.equal(b.latest("error").error, 4);
  assert.equal(connect().room().self, 3);
  assert.equal(connect().latest("error").error, 2);
  assert.equal(connect({role: 1}).room().self, 0);
});

test("three seats, one observer, ordered input and strict terminal agreement", t => {
  const {play, connect} = harness(t);
  const {match, players} = play();
  const viewer = connect({role: 1});
  viewer.write({op: "loaded", match, map: 5});
  viewer.write({op: "pull", match, frame: 0});
  viewer.write({op: "input", match, frame: 0, keys: 91});
  assert.equal(viewer.latest("error").error, 4);
  for (const i of [2, 0, 1]) players[i].write({op: "input", seat: 99, match, frame: 0, keys: 128 + i});
  assert.deepEqual(viewer.latest("frames").frames, [[128, 129, 130]]);
  for (const p of players) {
    assert.deepEqual(p.mail.filter(x => x.op === "input").map(x => x.seat), [3, 1, 2]);
    p.write({op: "finish", frame: 0, match, value: 77});
  }
  for (const p of [...players, viewer]) assert.equal(p.room().result, 77);
  const replay = connect({role: 2});
  assert.equal(replay.room().phase, 3);
  replay.write({op: "loaded", match, map: 5});
  players[1].drop();
  assert.equal(players[2].room().self, 3);
  players[0].write({op: "reset"});
  assert.equal(players[2].room().self, 2);
  assert.deepEqual(players[0].room().ready, [0, 0]);
  replay.write({op: "pull", match, frame: 0});
  assert.deepEqual(replay.latest("frames").frames, [[128, 129, 130]]);
  assert.equal(replay.room().phase, 5);
  assert.equal(replay.room().count, 3);
  players[0].drop();
  players[2].drop();
  const replacement = connect({kind: 1});
  replay.drop();
  viewer.drop();
  assert.equal(connect().room().count, 2);
  assert.equal(replacement.room().count, 2);
});

function mixed(t, mode, options) {
  const {connect, pool} = harness(t, options);
  const a = connect({mode, batch: 1}, "a");
  const b = connect({mode, batch: 1}, "b");
  const legacy = connect({mode}, "legacy");
  for (const p of [a, b, legacy]) p.write(ready);
  a.write(launch);
  const {match} = a.room();
  const v = connect({mode, role: 1});
  for (const p of [a, b, legacy, v]) p.write({op: "loaded", match, map: 5});
  v.write({op: "pull", frame: 0, match});
  const input = (p, frame, keys) => p.write({op: "input", match, frame, keys});
  return {a, b, legacy, v, input, match, connect, pool};
}

test("batched lockstep waits for the full row and resumes without leaking incomplete columns", t => {
  const {a, b, legacy, v, input, match, connect} = mixed(t, 0);
  input(a, 0, 255);
  input(a, 1, 128);
  input(legacy, 0, 4);
  assert.equal(a.latest("frames"), undefined);
  assert.equal(b.latest("input"), undefined);
  assert.equal(legacy.mail.filter(x => x.op === "input").length, 3);
  assert.deepEqual(v.latest("frames").frames, []);
  a.drop();
  const again = connect({op: "resume", match, token: a.room().token, frame: 0}, "a");
  assert.equal(again.latest("resumed").next, 2);
  assert.equal(again.latest("input"), undefined);
  input(b, 0, 14);
  input(legacy, 1, 9);
  input(b, 1, 13);
  const packets = b.mail.filter(x => x.op === "frames");
  assert.deepEqual(packets.map(x => x.frames[0]), [[255, 14, 4], [128, 13, 9]]);
  assert.deepEqual(again.mail.filter(x => x.op === "frames"), packets);
  assert.deepEqual(v.mail.filter(x => x.op === "frames").slice(1), packets);
  assert.equal(legacy.latest("frames"), undefined);
});

test("rollback flushes early by time or size and never delivers an old timer after a resume", async t => {
  const {a, b, legacy, v, input, match, connect} = mixed(t, 1);
  input(a, 0, 1);
  assert.equal(legacy.latest("input").keys, 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(b.latest("inputs").inputs, [[1, 0, 1]]);
  for (let f = 1; f <= 16; f++) input(a, f, f);
  assert.equal(b.latest("inputs").inputs.length, 16);
  input(b, 0, 13);
  assert.deepEqual(v.latest("frames").frames, []);
  a.drop();
  const again = connect({op: "resume", match, token: a.room().token, frame: 0}, "a");
  assert.deepEqual(b.latest("inputs").inputs, [[2, 0, 13]]);
  assert.equal(again.latest("resumed").next, 17);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(again.mail.filter(p => p.op === "inputs").map(p => p.inputs.length), [16, 2]);
  input(legacy, 0, 8);
  assert.deepEqual(again.latest("inputs").inputs, [[3, 0, 8]]);
  assert.deepEqual(v.latest("frames").frames, [[1, 13, 8]]);
  assert.equal(legacy.latest("inputs"), undefined);
  input(b, 1, 13);
  for (const p of [legacy, again, b]) p.write({op: "finish", frame: 0, match, value: 42});
  assert.deepEqual(again.latest("inputs").inputs, [[2, 1, 13]]);
  assert.equal(again.room().phase, 5);
  again.write({op: "reset"});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(again.mail.at(-1).phase, 2);
});

test("the pool can independently disable batches without changing player handshakes", t => {
  const {a, b, input} = mixed(t, 1, {batch: false});
  input(a, 0, 9);
  assert.equal(b.latest("input").keys, 9);
  assert.equal(b.latest("inputs"), undefined);
});

test("disabling rollback batches keeps lockstep rows and the old rollback input path", t => {
  const fast = mixed(t, 1, {rollbackBatch: false});
  fast.input(fast.a, 0, 4);
  assert.equal(fast.b.latest("input").keys, 4);
  const lock = mixed(t, 0, {rollbackBatch: false});
  lock.input(lock.a, 0, 5);
  lock.input(lock.b, 0, 6);
  lock.input(lock.legacy, 0, 7);
  assert.equal(lock.b.latest("input"), undefined);
  assert.deepEqual(lock.b.latest("frames").frames, [[5, 6, 7]]);
});

test("one-use reconnect token is bound to account and match, with incomplete tail", t => {
  const {play, connect} = harness(t);
  const {match, players} = play();
  const token = players[2].room().token;
  const resume = {op: "resume", token, match, frame: 0};
  players.forEach((p, i) => p.write({op: "input", keys: i, frame: 0, match}));
  players[2].drop();
  players[0].write({op: "input", keys: 7, frame: 1, match});
  assert.equal(connect(resume, "user-1").latest("error").error, 7);
  assert.equal(connect({...resume, match: 0}, "user-2").latest("error").error, 7);
  const c = connect(resume, "user-2");
  assert.equal(c.room().self, 3);
  assert.deepEqual(c.latest("frames").frames, [[0, 1, 2]]);
  assert.equal(c.latest("input").keys, 7);
  assert.equal(c.latest("resumed").next, 1);
  assert.equal(connect(resume, "user-2").latest("error").error, 7);
  players[2].write({op: "input", keys: 91, frame: 1, match});
  assert.equal(players[0].latest("input").keys, 7);
});

test("a lost resume reply allows a bounded retry only until the first client packet", t => {
  const {play, connect, tick} = harness(t);
  const {players, match} = play();
  const resume = {op: "resume", token: players[0].room().token, match, frame: 0};
  players[0].drop();
  const first = connect(resume, "user-0");
  assert.equal(first.room().self, 1);
  first.drop();
  assert.equal(connect(resume, "user-1").latest("error").error, 7);
  const second = connect(resume, "user-0");
  assert.equal(second.room().self, 1);
  second.write({op: "ping"});
  second.drop();
  assert.equal(connect(resume, "user-0").latest("error").error, 7);
  const rotated = {...resume, token: second.room().token};
  tick(9000);
  const third = connect(rotated, "user-0");
  assert.equal(third.room().self, 1);
  third.drop();
  tick(1000);
  assert.equal(connect(rotated, "user-0").latest("error").error, 7);
  assert.equal(connect({...resume, token: third.room().token}, "user-0").room().self, 1);
});

test("abort instead of crediting a disconnected player", t => {
  const {play, tick, connect} = harness(t);
  const {players} = play();
  players[1].drop();
  tick(9999);
  assert.equal(players[0].latest("error"), undefined);
  tick(1);
  assert.equal(players[0].latest("error").error, 9);
  assert.equal(players[2].latest("error").fatal, 1);
  tick(1000);
  assert.equal(connect({kind: 1}).room().self, 1);
});

function loadedMatch(t, mode, modern) {
  const {pool, connect, tick} = harness(t);
  const request = {...join, op: modern ? "match2" : "join", mode, batch: 1};
  const players = ["a", "b"].map(user => connect(request, user));
  let serial = 0;
  function control(p, name, args, legacy) {
    if (!modern) return p.write(legacy);
    p.write({op: "control", name, args, serial: ++serial});
    assert.equal(p.latest("control").status, 1);
  }
  for (const p of players) control(p, "match ready", [1], ready);
  control(players[0], "match start", [], launch);
  const {match} = players[0].room();
  tick(5000); // The play deadline starts when the last map finishes loading.
  for (const p of players) control(p, "match loaded", [5], {op: "loaded", match, map: 5});
  assert.ok(players.every(p => p.room().phase === 4));
  function heartbeat(ms) {
    for (let left = ms; left > 0; left -= 5000) {
      for (const p of players) p.write({op: "ping"});
      tick(Math.min(left, 5000));
    }
  }
  const input = (seat, frame) => players[seat].write({op: "input", frame, match, keys: 1});
  function expectTimeout(frame) {
    heartbeat(10000);
    input(0, frame); // One player's input cannot advance the clock.
    heartbeat(19999);
    assert.ok(players.every(p => !p.latest("error")));
    assert.ok(pool.budget.reserved > 0);
    heartbeat(1);
    for (const p of players) assert.deepEqual(p.latest("error"), {op: "error", error: 9, fatal: 1});
    assert.deepEqual([pool.connections.size, pool.rooms.size, pool.bytes], [0, 0, 0]);
    assert.deepEqual([pool.budget.reserved, pool.budget.rate, pool.budget.bandwidth], [0, 0, 0]);
  }
  return {heartbeat, input, expectTimeout};
}

for (const [name, mode, modern] of [["lock", 0, true], ["roll", 1, true], ["legacy party", 1, false]]) {
  test(name + ": heartbeats cannot keep an incomplete first frame alive", t => {
    loadedMatch(t, mode, modern).expectTimeout(0);
  });

  test(name + ": only a complete frame restarts the play deadline", t => {
    const {heartbeat, input, expectTimeout} = loadedMatch(t, mode, modern);
    heartbeat(15000);
    input(0, 0);
    input(1, 0);
    expectTimeout(1);
  });
}

test("duplicate bytes are idempotent, conflicts abort, excessive lead is rejected", t => {
  const {play} = harness(t);
  const {match, players: [a, b]} = play(2);
  const input = {op: "input", frame: 0, keys: 128, match};
  a.write(input);
  a.write(input);
  assert.equal(b.mail.filter(x => x.op === "input").length, 1);
  for (let frame = 1; frame <= 64; frame++) a.write({...input, frame});
  assert.equal(a.latest("error").error, 7);
  assert.equal(b.latest("input").frame, 63);
  a.write({...input, keys: 129});
  assert.equal(b.latest("error").error, 8);
});

test("observer must load again after an interrupted launch", t => {
  const {connect} = harness(t);
  const a = connect(), b = connect(), v = connect({role: 1});
  a.write(ready);
  b.write(ready);
  a.write(launch);
  v.write({op: "loaded", map: 5, match: a.room().match});
  b.drop();
  assert.equal(v.room().phase, 2);
  const c = connect();
  a.write(ready);
  c.write(ready);
  a.write(launch);
  for (const p of [a, c]) p.write({op: "loaded", match: a.room().match, map: 3});
  assert.equal(v.room().phase, 3);
  v.write({op: "loaded", match: a.room().match, map: 3});
  assert.equal(v.room().phase, 4);
});

test("room messages are seat-scoped and poses cannot cross maps", t => {
  const {connect} = harness(t);
  const [a, b, c] = Array.from({length: 3}, () => connect({mode: 2}));
  a.write({op: "send", to: 2, value: 3, from: 3});
  assert.deepEqual(b.latest("message"), {op: "message", from: 1, value: 3});
  assert.equal(c.latest("message"), undefined);
  c.write({op: "zone", value: 42});
  a.write({op: "pose", x: 1, y: 2, dir: 6});
  assert.equal(b.latest("pose").seat, 1);
  assert.equal(c.latest("pose"), undefined);
  a.write({op: "zone", value: 42});
  assert.equal(b.latest("gone").seat, 1);
});

test("social storage commits before publication and handles conflicts and outages", t => {
  const db = new Map();
  const store = {
    load: () => db,
    commit(id, rules, key, expected, value) {
      assert.equal(id, 7);
      assert.equal(rules, 1);
      if (value === 42) throw new Error("offline");
      if ((db.get(key) ?? 0) !== expected) return false;
      db.set(key, value);
      return true;
    },
  };
  const {connect} = harness(t, {store});
  const a = connect({mode: 2}), b = connect({mode: 2});
  const write = {op: "cas", key: 5, expected: 0, value: 8};
  a.write(write);
  assert.equal(a.latest("cas").status, 1);
  b.write(write);
  assert.equal(b.latest("cas").status, -1);
  db.set(5, 11);
  b.write({...write, expected: 8});
  assert.equal(b.latest("cas").value, 11);
  a.write({...write, expected: 11, value: 42});
  assert.equal(a.latest("error").error, 10);
  assert.equal(b.latest("shared").value, 11);
  a.drop();
  b.drop();
  assert.equal(connect({mode: 2}).latest("shared").value, 11);
});

test("a reporting seat receives the terminal decision after a transient disconnect", t => {
  const {play, connect} = harness(t);
  const {players: [a, b], match} = play(2);
  const input = {op: "input", frame: 0, keys: 1, match};
  const finish = {op: "finish", frame: 0, value: 55, match};
  a.write(input);
  b.write(input);
  a.write(finish);
  const token = a.room().token;
  a.drop();
  b.write(finish);
  assert.equal(b.room().phase, 4);
  const resumed = connect({op: "resume", token, frame: 1, match}, "user-0");
  assert.equal(resumed.room().phase, 5);
  assert.equal(resumed.room().result, 55);
  assert.equal(b.room().phase, 5);
});

test("settlement waits for both transport and delivery-ack backpressure to clear on resume", t => {
  const {connect, pool} = harness(t, {deliveryAcks: true});
  const peers = ["a", "b", "c"].map(name => connect({flow: 1, batch: 1}, name));
  for (const p of peers) p.write(ready);
  peers[0].write(launch);
  const {match} = peers[0].room();
  for (const p of peers) p.write({op: "loaded", map: 5, match});
  for (const p of peers) p.write({op: "input", frame: 0, keys: 1, match});
  const room = pool.rooms.get(7);
  const finish = {op: "finish", frame: 0, value: 93, match};
  peers[0].write(finish);
  peers[1].write(finish);
  room.players[0].socket.bufferedAmount = 512 * 1024 - 1;
  room.players[1].connection.queued = 512 * 1024 - 1;
  peers[2].write(finish);
  assert.equal(room.current.phase, 4);
  assert.equal(room.last, undefined);
  assert.equal(pool.connections.size, 1);
  assert.ok(pool.budget.reserved > 0);
  const resume = i => connect({op: "resume", token: peers[i].room().token, match, frame: 1}, i ? "b" : "a");
  const a = resume(0);
  assert.equal(a.room().phase, 4);
  assert.equal(peers[2].room().phase, 4);
  const b = resume(1);
  for (const p of [a, b, peers[2]]) {
    assert.equal(p.room().phase, 5);
    assert.equal(p.room().result, 93);
    assert.equal(p.room().endFrame, 0);
  }
  assert.equal(pool.budget.reserved, 0);
});

test("only one terminal control packet per player can bypass an exhausted data budget", t => {
  const {play, pool} = harness(t);
  const {players, match} = play(2);
  for (const p of players) p.write({op: "input", frame: 0, keys: 1, match});
  const finish = {op: "finish", frame: 0, value: 72, match};
  players[0].write(finish);
  const room = pool.rooms.get(7);
  const before = pool.budget.metrics.sent;
  room.out.packets = 0;
  pool.budget.shared.bytes = 0;
  room.players[1].out.packets = 0;
  players[1].write(finish);
  for (const p of players) {
    p.write(finish);
    assert.equal(p.room().result, 72);
    assert.equal(p.mail.filter(x => x.phase === 5).length, 1);
  }
  assert.equal(pool.budget.metrics.sent, before + 2);
  assert.equal(pool.budget.metrics.limited, 0);
  players[1].write({op: "ping"});
  assert.equal(pool.budget.metrics.limited, 1);
  assert.equal(players[1].latest("pong"), undefined);
});

test("replay pages stop exactly at the terminal frame across a chunk boundary", t => {
  const {play, connect, tick} = harness(t);
  const {players, match} = play(2);
  for (let frame = 0; frame < 520; frame++) {
    players.forEach((p, i) => p.write({op: "input", frame, keys: (frame + i) & 255, match}));
    tick(16);
  }
  for (const p of players) p.write({op: "finish", frame: 512, match, value: -3});
  const v = connect({role: 2});
  v.write({op: "loaded", match, map: 5});
  const rows = [];
  do {
    v.write({op: "pull", match, frame: rows.length});
    const page = v.latest("frames");
    assert.equal(page.start, rows.length);
    assert.ok(page.frames.length > 0 && page.frames.length <= 128);
    rows.push(...page.frames);
  } while (!v.latest("frames").live);
  assert.equal(rows.length, 513);
  assert.deepEqual(rows[511], [255, 0]);
  assert.deepEqual(rows[512], [0, 1]);
  assert.equal(v.room().result, -3);
});

test("different terminal reports abort instead of creating a replay", t => {
  const {play, connect} = harness(t);
  const {players, match} = play(2);
  for (const p of players) p.write({op: "input", frame: 0, keys: 1, match});
  players.forEach((p, i) => p.write({op: "finish", frame: 0, value: i, match}));
  assert.ok(players.every(p => p.latest("error").error === 8));
  assert.equal(connect({role: 2}).latest("error").error, 1);
});

test("host rulings are ordered, rejected ballots do not apply and an old ballot cannot be replayed", t => {
  const {connect, tick} = harness(t);
  function actor(account) {
    const client = connect({mode: 2, ext: 1}, account);
    let serial = 0;
    return Object.assign(client, {
      call(name, ...args) {
        client.write({op: "command", serial: ++serial, name, args});
        return client.latest("reply").status;
      },
      get(name) { return client.mail.findLast(x => x.op === "update" && x.name === name)?.values; },
    });
  }
  const a = actor("one"), b = actor("two"), c = actor("three");
  assert.equal(a.room().world, 1);
  assert.equal(a.room().archive, 0);
  assert.equal(b.call("turns", 1, 3, 1, 4), -4);
  assert.equal(a.call("turns", 1, 3, 1, 4), 1);
  assert.deepEqual(c.get("turn"), [1, 1, 1]);
  assert.equal(c.call("act", 1, 2, 200), -4);
  assert.equal(a.call("act", 1, 9, 200), -4);
  assert.equal(a.call("act", 1, 2, 30), 1);
  assert.equal(a.call("act", 1, 2, 50), -4);
  assert.deepEqual(a.get("request"), [1, 1, 2, 30]);
  assert.equal(b.get("request"), undefined);
  assert.equal(c.get("event"), undefined);
  assert.equal(b.call("decide", 1, 1, 9), -4);
  assert.equal(a.call("decide", 1, 1, 27), 1);
  for (const p of [a, b, c]) assert.deepEqual(p.get("event"), [1, 1, 2, 30, 27, 1]);
  assert.equal(a.call("decide", 1, 1, 27), -4);
  assert.equal(b.call("act", 2, 4, 11), 1);
  assert.equal(a.call("decide", 2, 0, 999), 1);
  assert.deepEqual(c.get("event"), [2, 2, 4, 11, 0, 0]);
  tick(3001);
  assert.deepEqual(b.get("event"), [3, 3, 0, 0, 0, -1]);
  a.drop();
  assert.deepEqual(b.get("event"), [4, 1, 0, 0, 0, -2]);
  assert.equal(b.get("turn")[2], 0);
  assert.equal(b.call("turns", 2, 0, 0, 50), 1);
  assert.equal(b.call("act", 5, 9, 27), 1);
  b.write({op:"command", serial:5, name:"act", args:[5,9,27]});
  assert.equal(b.latest("reply").status, -7);
  assert.deepEqual(c.get("event"), [5, 1, 9, 27, 27, 1]);
  assert.deepEqual(c.get("turn"), [6, 2, 2]);
});

test("reserve a full replay before launch and release on aborted loading and settlement", t => {
  const bytes = 422 * 512 * 2;
  const {connect, pool} = harness(t, {maxBytes: bytes});
  const peers = id => ["a","b"].map(account => connect({mode:0, batch:1}, account, id));
  const start = pair => {
    for (const p of pair) p.write(ready);
    pair[0].write(launch);
  };
  const a = peers(3), b = peers(4);
  start(a);
  assert.equal(pool.budget.reserved, bytes);
  start(b);
  assert.equal(b[0].room().phase, 2);
  assert.equal(b[0].latest("error").error, 10);
  a[1].drop();
  assert.equal(pool.budget.reserved, 0);
  start(b);
  const {match} = b[0].room();
  for (const p of b) p.write({op:"loaded", map:5, match});
  for (const p of b) p.write({op:"input", frame:0, keys:1, match});
  assert.equal(pool.budget.reserved + pool.bytes, bytes);
  for (const p of b) p.write({op:"finish", frame:0, value:1, match});
  assert.deepEqual([pool.budget.reserved, pool.budget.rate, pool.bytes], [0,0,1024]);
  b[0].write({op:"reset"});
  start(b);
  assert.equal(b[0].room().phase, 2);
  assert.equal(pool.budget.metrics.rejected, 2);
});

test("outbound capacity counts old clients and refuses an unaffordable launch", t => {
  const {connect, pool} = harness(t, {traffic: {roomRate: 200}});
  const a = connect({mode:0,batch:1}), b = connect({mode:0});
  a.write(ready); b.write(ready); a.write(launch);
  assert.equal(a.latest("error").error, 10);
  b.drop();
  const c = connect({mode:0,batch:1});
  a.write(ready); c.write(ready); a.write(launch);
  assert.equal(a.room().phase, 3);
  assert.equal(pool.budget.rate, 156);
});

test("mixed roster clients remap seats without replaying the map to capable peers", t => {
  const {connect, pool} = harness(t);
  const v2 = {mode:2,ext:1,rosterDelta:1,zoneBatch:1};
  const a = connect(v2);
  let serial = 0;
  const command = (name, ...args) => a.write({op:"command", name, args, serial:++serial});
  for (let i = 1; i <= 40; ++i) {
    command("spawn", i, i, 6, 3, 0, 0);
    for (let k = 1; k <= 4; ++k) command("attr", i, k, 5);
  }
  const old = connect({mode:2, ext:1});
  const before = a.mail.length;
  const b = connect(v2);
  assert.deepEqual(a.mail.slice(before).map(m => m.op), ["room"]);
  assert.equal(old.latest("update").name, "wallet");
  assert.equal(b.latest("snapshot").rows.length, 201);
  b.write({op:"command",name:"hero",serial:1,args:[2,3]});
  const n = a.mail.length;
  old.drop();
  assert.deepEqual(a.mail.slice(n).map(m => m.op), ["room"]);
  assert.equal(a.room().removed, 2);
  assert.equal(b.room().self, 2);
  b.write({op:"resync", epoch:0});
  assert.equal(b.room().repair, 1);
  const page = b.latest("snapshot");
  assert.equal(page.version, b.room().roster);
  assert.equal(page.rows[0][1], -2);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 8192);
  for (let i = 0; i < 6; i++) b.write({op:"resync", epoch:0});
  assert.equal(b.latest("error").error, 10);
  assert.equal(pool.budget.metrics.limited, 0);
});

test("positions coalesce by zone and stale poses do not follow a seat", t => {
  const {connect, pool} = harness(t);
  const peers = Array.from({length:8}, () => connect({mode:2, ext:1,poseBatch:1}));
  const room = pool.rooms.get(7);
  for (let i = 1; i <= 60; i++) peers[0].write({op:"pose", x:i, y:2, dir:4});
  peers[2].write({op:"zone", value:1,epoch:1});
  room.flushPoses();
  assert.deepEqual(peers[1].latest("poses").rows, [[1,60,2,4]]);
  assert.equal(peers[2].latest("poses"), undefined);
  peers[0].write({op:"pose", x:61, y:2, dir:4});
  peers[0].drop();
  assert.equal(room.poses.size, 0);
});

test("an old seat cannot silently outgrow its delivery budget in a large lockstep room", t => {
  const {connect, pool} = harness(t, {limit:80});
  const players = Array.from({length:80}, (_,i) => connect({mode:0,batch:Number(i !== 0)}));
  for (const p of players) p.write(ready);
  players[0].write(launch);
  assert.equal(players[0].latest("error").error, 10);
  assert.equal(pool.budget.reserved, 0);
});

test("late live readers reserve a share, release it on leave and cannot displace players", t => {
  const {connect, play, pool} = harness(t, {traffic:{roomRate:630}});
  const {players, match} = play(2);
  const v = connect({role:1});
  const rate = pool.budget.rate;
  assert.equal(rate, 390);
  const other = connect({role:1});
  assert.equal(other.room().phase, 3);
  assert.equal(connect({role:1}).latest("error").error, 10);
  other.drop();
  assert.equal(pool.budget.rate, rate);
  v.drop();
  assert.equal(pool.budget.rate, 312);
  for (const p of players) p.write({op:"input", frame:0, keys:0, match});
  for (const p of players) p.write({op:"finish", frame:0, value:9, match});
  assert.deepEqual([pool.budget.bandwidth, pool.budget.rate], [0,0]);
});

test("an acknowledgement frees only the bytes preceding its own delivery marker", t => {
  const {connect, pool} = harness(t, {deliveryAcks:true});
  const p = connect({mode:2, flow:1});
  const c = pool.rooms.get(7).players[0].connection;
  c.queued = 65535;
  p.write({op:"ping"});
  const marker = p.latest("drain");
  assert.ok(marker.id);
  p.write({op:"ping"});
  const after = c.queued - c.waiting;
  p.write({op:"ack", id:marker.id+1});
  assert.ok(c.waiting > 0);
  p.write({op:"ack", id:marker.id});
  p.write({op:"ack", id:marker.id});
  assert.equal(c.queued, after);
  c.queued = 512 * 1024;
  p.write({op:"ping"});
  assert.equal(c.socket.readyState, 3);
});
