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
