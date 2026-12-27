import test from "node:test";
import assert from "node:assert/strict";
import { PartyPool } from "./netplay-party.mjs";

const join = {op: "join", kind: 0, role: 0, min: 2, max: 0, rules: 1};
const ready = {op: "ready", value: 1};
const launch = {op: "launch"};

function harness(t, mode = 1) {
  let now = 0;
  const pool = new PartyPool({clock: () => now});
  const tick = ms => { now += ms; pool.sweep(); };
  function connect(args = {}, account = "guest") {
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
    pool.connect(7, socket, account);
    write(args.op ? args : {...join, mode, ...args});
    return {write, drop, latest, room: () => latest("room")};
  }
  const players = [connect({}, "user-0"), connect({}, "user-1")];
  for (const p of players) p.write(ready);
  players[0].write(launch);
  const {match} = players[0].room();
  tick(5000); // The play deadline starts after loading.
  for (const p of players) p.write({op: "loaded", map: 5, match});
  assert.ok(players.every(p => p.room().phase === 4));
  t.after(() => {
    for (const c of [...pool.connections]) pool.disconnect(c, true);
  });
  return {connect, tick, players, match};
}

test("only the same account can retry a lost resume reply before its first packet", t => {
  const {connect, players, match} = harness(t);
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
});

test("heartbeats cannot keep an incomplete first lockstep frame alive", t => {
  const {players, match, tick} = harness(t, 0);
  function heartbeat(ms) {
    for (let left = ms; left > 0; left -= 5000) {
      for (const p of players) p.write({op: "ping"});
      tick(Math.min(left, 5000));
    }
  }
  heartbeat(10000);
  players[0].write({op: "input", frame: 0, match, keys: 1});
  heartbeat(19999);
  assert.ok(players.every(p => !p.latest("error")));
  heartbeat(1);
  for (const p of players) assert.deepEqual(p.latest("error"), {op: "error", error: 9, fatal: 1});
});

test("different terminal reports abort instead of creating a replay", t => {
  const {connect, players, match} = harness(t);
  for (const p of players) p.write({op: "input", frame: 0, keys: 1, match});
  players.forEach((p, i) => p.write({op: "finish", frame: 0, value: i, match}));
  assert.ok(players.every(p => p.latest("error").error === 8));
  assert.equal(connect({role: 2}).latest("error").error, 1);
});
