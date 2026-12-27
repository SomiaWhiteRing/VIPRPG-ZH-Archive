import assert from "node:assert/strict";
import test from "node:test";
import { PartyPool } from "./netplay-party.mjs";

function harness(t, options = {}) {
  let now = 0;
  const pool = new PartyPool({clock: () => now, limit: 32, ...options});
  function enter(zone, cap = 10, {rules = 1, max = 32, status = 1} = {}) {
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
    assert.deepEqual(call("enter", [7, rules, max, zone, cap]), [status]);
    return {mail, update, call, drop: () => socket.dispatchEvent(new Event("close"))};
  }
  t.after(() => {
    for (const c of [...pool.connections]) pool.disconnect(c, true);
    assert.equal(pool.domains.rooms.size, 0);
  });
  return {
    enter, advance: ms => { now += ms; },
    pool, channel: (v = 1) => pool.domains.rooms.get("map/7").versions.get(v),
    flush: () => pool.domains.rooms.get("map/7").versions.get(1).flush(),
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
  const {enter, advance} = harness(t, {mapLimits: {7: {zones: {2: 1}}}});
  const a = enter(1), b = enter(2, 1);
  b.mail.length = 0;
  assert.deepEqual(a.call("go", [2, 1]), [-2]);
  assert.deepEqual(a.call("go", [2, 2]), [-2]);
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

test("the first visitor cannot reserve room capacity, a version, or a zone limit", t => {
  const {enter, channel, pool} = harness(t);
  const a = enter(1, 1, {max: 1});
  const other = enter(1, 8, {rules: 33});
  assert.deepEqual(other.call("cas", [1, 0, 9]), [1, 1, 9]);
  const b = enter(2, 8);
  assert.deepEqual(b.call("go", [1, 8]), [1]);
  assert.deepEqual(b.update("info").slice(1), [2, 2, 1, 2, 8, 32]);
  assert.deepEqual(a.update("info").slice(1), [2, 2, 1, 2, 32, 32]);
  assert.equal(channel().zones.get(1).max, 32);
  assert.deepEqual(b.call("cas", [1, 0, 2]), [1, 1, 2]);
  assert.equal(channel(33).players.length, 1);
  other.drop();
  assert.equal(channel(33), undefined);
  assert.equal(pool.domains.rooms.get("map/7").occupants, 2);
  b.drop();
  assert.equal(pool.domains.rooms.get("map/7").occupants, 1);
  assert.deepEqual(a.call("leave"), [1]);
  assert.equal(channel(), undefined);
});

test("crowd reports a usable zone cap even when clients declare different limits", t => {
  const {enter} = harness(t);
  const a = enter(1, 1, {max: 4});
  enter(1, 2, {max: 4});
  assert.deepEqual(a.update("info").slice(-2), [4, 4]);
  assert.deepEqual(a.call("go", [2, a.update("info")[5]]), [1]);
  for (let i = 0; i < 3; i++) enter(2, 8);
  assert.deepEqual(a.update("info").slice(-2), [4, 32]);
  enter(2, 8);
  assert.deepEqual(a.update("info").slice(-2), [32, 32]);
  assert.deepEqual(a.call("go", [3, a.update("info")[5]]), [1]);
});

test("trusted caps survive moves, reconnects and conflicting client requests", t => {
  const config = {7: {capacity: 4, zoneCapacity: 2, zones: {7: 1}, rules: 1}};
  const {enter, channel} = harness(t, {mapLimits: config});
  config[7].zones[7] = 20;
  enter(7, 12, {rules: 2, status: -3});
  const a = enter(7, 32), b = enter(1, 1), c = enter(1, 32);
  assert.deepEqual(a.update("info").slice(-2), [1, 4]);
  assert.deepEqual(b.update("info").slice(-2), [2, 4]);
  assert.deepEqual(c.call("go", [7, 32]), [-2]);
  assert.deepEqual(a.call("go", [1, 32]), [-2]);
  assert.equal(channel().zones.get(1).members.size, 2);
  const d = enter(2, 10);
  const e = enter(3, 10, {status: -2});
  assert.equal(channel().zones.has(3), false);
  d.drop();
  assert.deepEqual(e.call("enter", [7, 1, 32, 3, 32]), [1]);
  a.drop();
  assert.deepEqual(b.call("go", [7, 1]), [1]);
  assert.deepEqual(c.call("go", [7, 2]), [-2]);
});

test("empty zones expire after 10s, return cancels expiry, seats and keys survive", t => {
  const {enter, channel, advance, pool} = harness(t);
  const a = enter(1), b = enter(2);
  assert.deepEqual(a.call("cas", [1, 0, 42]), [1, 1, 42]);
  assert.deepEqual(a.call("go", [3, 10]), [1]);
  b.drop();
  advance(9999);
  pool.sweep();
  assert.equal(channel().zones.size, 3);
  assert.deepEqual(a.call("go", [1, 8]), [1]);
  advance(1);
  pool.sweep();
  assert.deepEqual([...channel().zones.keys()], [1, 3]);
  advance(9999);
  pool.sweep();
  assert.deepEqual([...channel().zones.keys()], [1]);
  assert.deepEqual(a.call("cas", [1, 42, 43]), [1, 1, 43]);
});

test("idle zones never block fresh transfers even before the next sweep", t => {
  const {enter, channel, advance} = harness(t);
  const stable = enter(0), traveler = enter(1);
  for (let zone = 2; zone <= 600; zone++) {
    advance(500);
    assert.deepEqual(traveler.call("go", [zone, 8]), [1]);
    assert.ok(channel().zones.size <= 256);
  }
  assert.equal(channel().zones.get(0).members.size, 1);
  assert.equal(channel().zones.get(600).members.size, 1);
  assert.deepEqual(stable.call("go", [600, 8]), [1]);
});

test("invalid map profiles fail at service startup", () => {
  for (const mapLimits of [null, [], {0: {}}, {7:{capacity: 33}}, {7:{zoneCapacity: 0}},
    {7:{zones: {"03": 1}}}, {7:{capacity: 1, zones: {5: 2}}}, {7:{zoneCapcity: 3}}, {7:{rules:-1}}])
    assert.throws(() => new PartyPool({mapLimits}), /Invalid/);
});

test("record limits cover pre-link reuse, close/error races and reserve interactive seats", t => {
  const {pool, enter, advance} = harness(t);
  const record = account => {
    const socket = new EventTarget();
    const mail = [];
    Object.assign(socket, {readyState: 1, bufferedAmount: 0,
      send: text => mail.push(JSON.parse(text)), close() { this.readyState = 3; }});
    pool.connect(1, socket, account, 0, {scope:"records", records:true});
    return {socket, mail};
  };
  const a = record("busy");
  record("busy");
  assert.equal(record("busy").mail[0].error, 10);
  a.socket.dispatchEvent(new Event("error"));
  a.socket.dispatchEvent(new Event("close"));
  assert.equal(pool.recordCount, 1);
  assert.equal(record("busy").mail.length, 0);
  for (let i = 2; i < 256; i++) assert.equal(record("user"+i).mail.length, 0);
  assert.equal(record("extra").mail[0].error, 10);
  const player = enter(1);
  advance(5000);
  pool.sweep();
  assert.equal(pool.recordCount, 0);
  assert.equal(pool.recordSessions.size, 0);
  assert.equal(pool.connections.size, 1);
  assert.deepEqual(player.call("cas", [1, 0, 3]), [1, 1, 3]);
});
