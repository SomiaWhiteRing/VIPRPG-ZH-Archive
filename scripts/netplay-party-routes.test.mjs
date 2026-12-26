import assert from "node:assert/strict";
import {test} from "node:test";
import {PartyRoutes} from "./netplay-party-routes.mjs";

const members = n => Array.from({length: n}, (_, i) => ({hybrid: true, seat: i + 1, socket: {}, packets: []}));
const send = (p, data) => p.packets.push(data);

test("RTC signalling is scoped to the match and both admitted, opted-in endpoints", () => {
  const players = members(6);
  const [a, b, c, d, observer, relay] = players;
  observer.role = 1;
  relay.hybrid = false;
  const routes = new PartyRoutes(42, players, send);
  assert.equal(observer.packets.length + relay.packets.length, 0);
  assert.deepEqual(new Set(a.packets[0].seats), new Set([2, 3, 4]));
  const description = {type: "offer", sdp: "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"};
  const signal = {op: "route", kind: "signal", match: 42, to: 2, from: 99, value: {description, extra: "discard"}};
  for (const p of [b, observer, relay, {...a}]) routes.receive(p, signal, 0);
  routes.receive(a, {...signal, match: 44}, 0);
  routes.receive(a, {...signal, value: {description: {...description, sdp: description.sdp + "m=audio 9"}}}, 0);
  routes.receive(a, signal, 0);
  routes.receive(a, signal, 0);
  assert.equal(b.packets.length, 2);
  assert.deepEqual(b.packets[1], {op: "route", kind: "signal", match: 42, from: 1, value: {description}});
  assert.equal(c.packets.length + d.packets.length, 2);
  routes.receive(a, {kind: "ping", seq: 9, match: 42, to: 2}, 200);
  routes.receive(a, {kind: "ping", seq: 10, match: 42, to: 2}, 250);
  for (const seq of [10, 9, 9]) routes.receive(b, {kind: "pong", seq, match: 42, to: 1}, 300);
  assert.equal(b.packets.length, 3);
  assert.deepEqual(a.packets.slice(1), [{op: "route", kind: "pong", from: 2, match: 42, seq: 9}]);
});

test("a large roster has a symmetric, constant degree overlay", () => {
  const players = members(128);
  const routes = new PartyRoutes(15, players, send);
  for (const p of players) {
    const peers = p.packets[0].seats;
    assert.equal(peers.length, 4);
    assert.ok(!peers.includes(p.seat));
    for (const seat of peers) assert.ok(players[seat - 1].packets[0].seats.includes(p.seat));
  }
  routes.receive(players[1], {match: 15, to: 95, kind: "ping", seq: 1}, 1000);
  assert.equal(players[94].packets.length, 1);
});
