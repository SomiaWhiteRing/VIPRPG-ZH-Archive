import assert from "node:assert/strict";
import test from "node:test";
import { PartyPool } from "./netplay-party.mjs";

function harness(t) {
  let now = 0;
  const pool = new PartyPool({clock: () => now, limit: 32});
  function enter(zone, cap = 10) {
    const socket = new EventTarget();
    const mail = [];
    Object.assign(socket, {
      readyState: 1, bufferedAmount: 0,
      send: text => mail.push(JSON.parse(text)),
      close() { this.readyState = 3; },
    });
    let serial = 0;
    const send = packet => socket.dispatchEvent(new MessageEvent("message", {data: JSON.stringify(packet)}));
    const update = name => mail.findLast(packet => packet.name === name)?.values;
    const call = (name, args = [], generation) => {
      send({op: "call", name: "map " + name, args, serial: ++serial, generation});
      return mail.findLast(packet => packet.serial === serial)?.result;
    };
    pool.connect(7, socket);
    send({op: "link", scope: "map"});
    assert.deepEqual(call("enter", [7, 1, 32, zone, cap]), [1]);
    return {mail, update, call};
  }
  t.after(() => {
    for (const c of [...pool.connections]) pool.disconnect(c, true);
    assert.equal(pool.domains.rooms.size, 0);
  });
  return {
    enter, advance: ms => { now += ms; },
    flush: () => pool.domains.rooms.get("map/7").channel.flush(),
  };
}

test("moving only refreshes the affected map zones and the entering seat", t => {
  const {enter, flush} = harness(t);
  const a = enter(1), b = enter(1), c = enter(2), d = enter(3);
  const version = a.update("info")[4];
  a.call("pose", [4, 5, 1]);
  c.call("pose", [6, 7, 2]);
  flush();
  for (const player of [a, b, c, d]) player.mail.length = 0;
  d.call("say", [333]);
  d.call("pose", [3, 4, 1]);
  a.call("pose", [8, 9, 1]); // pending at departure, never visible in zone 2
  assert.deepEqual(a.call("go", [2, 10]), [1]);
  assert.deepEqual(a.update("info"), [1, 4, 2, 2, version, 10, 32]);
  assert.deepEqual(a.update("poses"), [3, 6, 7, 2]);
  assert.equal(a.mail.at(-1).op, "answer");
  assert.deepEqual(b.mail, [{op: "update", name: "crowd", values: [1, 1]}]);
  assert.deepEqual(c.mail, [{op: "update", name: "crowd", values: [2, 0]}]);
  assert.deepEqual(d.mail, [{op: "update", name: "message", values: [4, 333]}]);
  flush();
  assert.deepEqual(d.update("poses"), [4, 3, 4, 1]);
  assert.equal(c.update("poses"), undefined);
  a.call("pose", [1, 2, 3]);
  flush();
  assert.deepEqual(c.update("poses"), [1, 1, 2, 3]);
  assert.equal(b.update("poses"), undefined);
});

test("member changes advance the roster version without replaying every pose or redirecting tells", t => {
  const {enter, flush} = harness(t);
  const a = enter(1), b = enter(2), c = enter(1);
  c.call("pose", [8, 9, 4]);
  flush();
  a.mail.length = 0;
  const d = enter(1);
  const version = a.update("info")[4];
  assert.deepEqual(d.update("poses"), [3, 8, 9, 4]);
  assert.equal(a.update("poses"), undefined);
  a.call("tell", [2, 42], version);
  assert.deepEqual(b.update("message"), [1, 42]);
  assert.deepEqual(b.call("leave"), [1]);
  assert.deepEqual(a.update("info"), [1, 3, 3, 1, version + 1, 10, 32, 2]);
  assert.deepEqual(c.update("info"), [2, 3, 3, 1, version + 1, 10, 32, 2]);
  assert.equal(a.update("poses"), undefined);
  a.call("tell", [2, 43], version);
  assert.equal(c.update("message"), undefined);
  a.call("tell", [2, 44], version + 1);
  assert.deepEqual(c.update("message"), [1, 44]);
});

test("rejected transfers preserve the original zone and cannot accelerate refill", t => {
  const {enter, advance} = harness(t);
  const a = enter(1), b = enter(2, 1);
  b.mail.length = 0;
  assert.deepEqual(a.call("go", [2, 1]), [-2]);
  assert.deepEqual(a.call("go", [2, 2]), [-3]);
  assert.deepEqual(a.call("go", [1, 10]), [1]);
  assert.deepEqual(b.mail, []);
  for (const zone of [3, 1, 3, 1]) assert.deepEqual(a.call("go", [zone, 10]), [1]);
  advance(250);
  for (let i = 0; i < 4; i++) assert.deepEqual(a.call("go", [3, 10]), [-10]);
  assert.equal(a.update("info")[3], 1);
  advance(250);
  assert.deepEqual(a.call("go", [3, 10]), [1]);
  assert.equal(a.update("info")[3], 3);
  assert.deepEqual(b.mail, []);
});

test("32 seats making 128 transfers receive one destination snapshot per transfer", t => {
  const {enter, advance, flush} = harness(t);
  const players = Array.from({length: 32}, (_, i) => enter(1 + i % 4));
  players.forEach((player, i) => player.call("pose", [i, 0, 2]));
  flush();
  for (const p of players) p.mail.length = 0;
  for (let step = 1; step <= 4; step++) {
    advance(500);
    players.forEach((p, i) => {
      assert.deepEqual(p.call("go", [1 + (i + step) % 4, 10]), [1]);
      p.call("pose", [i, step, 2]);
    });
    flush();
  }
  const packets = players.flatMap(p => p.mail);
  assert.equal(packets.filter(p => p.name === "info").length, 128);
  // Each transfer only sends poses to the mover. Each flush sends one
  // pending position page per seat.
  assert.equal(packets.filter(p => p.name === "poses").length, 256);
  assert.ok(packets.length <= 128 * (10 + 10 + 3));
});
