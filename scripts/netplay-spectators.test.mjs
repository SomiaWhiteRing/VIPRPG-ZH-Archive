// Run with node --test scripts/netplay-spectators.test.mjs. Only loopback
// sockets and the in-memory room service are used, with no account or storage.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

async function startRelay(t) {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise(done => listener.close(done));
  const origin = "http://127.0.0.1:" + port;
  const processHandle = spawn(process.execPath, [fileURLToPath(new URL("./netplay-hk-relay.mjs", import.meta.url))], {
    env: { ...process.env, NETPLAY_PORT: String(port), NETPLAY_SITE_ORIGIN: origin, NETPLAY_SPACE_PATH: "1",
      NETPLAY_HK_IDENTITY_KEY: "", NETPLAY_EXTRA_SPACE_PATHS: "", NETPLAY_NEXT_SPACE_PATH: "", NETPLAY_GYOKURO_V12_PATH: "" },
    stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
  });
  const sockets = [];
  t.after(async () => {
    for (const client of sockets) client.terminate();
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      const exit = once(processHandle, "exit");
      processHandle.kill();
      await exit;
    }
  });
  for (let i = 0; i < 100; ++i) {
    if ((await fetch(origin + "/healthz").catch(() => null))?.ok) break;
    assert.equal(processHandle.exitCode, null);
    await delay(30);
  }
  return async function connect(path) {
    const ws = new WebSocket("ws://127.0.0.1:" + port + "/api/netplay/v1/1/" + path, { origin });
    sockets.push(ws);
    const messages = [];
    ws.on("message", (bytes, binary) => {
      const text = binary ? null : bytes.toString();
      if (text?.startsWith("{")) messages.push({op: "directory", ...JSON.parse(text)});
      else messages.push(binary ? bytes : text.startsWith("watch:") ? JSON.parse(text.slice(6)) : text);
    });
    await once(ws, "open");
    return {
      ws, messages,
      watch: data => ws.send("watch:" + JSON.stringify(data)),
      finish: data => ws.send("room:finish:" + JSON.stringify(data)),
      async take(op, accept = () => true) {
        for (let i = 0; i < 200; ++i) {
          const at = messages.findIndex(m => (m === op || m.op === op || op === "frames" && Buffer.isBuffer(m)) && accept(m));
          if (at >= 0) return messages.splice(at, 1)[0];
          await delay(10);
        }
        assert.fail("Expected " + op + ", got " + messages.map(m => m.op ?? String(m).slice(0, 40)).join(", "));
      },
    };
  };
}

function input(match, masks, digest = 129) {
  const packet = Buffer.alloc(16 + masks.length);
  packet.writeUInt32LE(match);
  packet.writeUInt32LE(1, 8);
  packet.writeUInt32LE(digest, 12);
  packet.set(masks, 16);
  return packet;
}

test("香港房间观战、换席和已确认输入", { timeout: 25000 }, async t => {
  const connect = await startRelay(t);
  const dir = async n => {
    const d = await connect("rooms?watch=1");
    d.key = String(n).padStart(24, "0");
    d.watch({op: "bind", key: d.key});
    await d.take("hello");
    return d;
  };
  const join = async (d, mode, code) => {
    const seat = await connect("42?mode=" + mode + "&roomAccess=1&finishSync=1&diagnostics=1");
    seat.ws.send("room:join:" + JSON.stringify({code, watch: d.key}));
    return seat;
  };
  const a = await dir(1), b = await dir(2), c = await dir(3);
  const host = await join(a, "create");
  const {instance} = await host.take("state");
  const watch = {op: "join", id: 42, instance};
  host.ws.send('room:password:{"enabled":true,"code":"0315"}');
  await host.take('room:settings:{"enabled":true,"code":"0315"}');
  c.watch({...watch, code: "1111"});
  assert.equal((await c.take("rejected")).reason, "password_incorrect");
  c.watch({...watch, code: "0315"});
  const waiting = await c.take("state");
  assert.equal(waiting.seat, 0);
  assert.equal(waiting.players.length, 1);
  assert.deepEqual(waiting.wins, [0]);
  assert(!("code" in waiting));
  host.watch({op:"bench", pair:waiting.pair});
  assert.equal((await host.take("state")).seat, 1);

  const guest = await join(b, "join", "0315");
  const {pair} = await host.take("state", m => m.players.length === 2);
  await guest.take("4");
  const setup = {op: "setup", stage: 4, format: 5, ready: true, pair};
  host.watch(setup);
  await host.take("state", m => m.ready[0]);
  host.watch({op: "bench", pair});
  assert.equal((await host.take("state")).seat, 1);
  guest.watch(setup);
  await host.take("state", m => m.phase === "select");
  c.watch({op:"exit"});
  await a.take("crowd", m => m.count === 0);
  const match = 712;
  for (const p of [host, guest]) p.finish({type: "start", match, enabled: true});
  await host.take("state", m => m.phase === "battle");
  assert(!a.messages.some(m => m.op === "publish"));
  c.watch({...watch, code:"0315"});
  for (const [client, bytes] of [[a, [0, 128, 5]], [b, [0, 12, 17]]]) {
    assert.equal((await client.take("publish")).first, 0);
    client.watch({op:"head", match, start:{seed:match, fighters:[1,2], map:6, maniacSeed:7, rng:Array(624).fill(42).join(" "), rounds:2}});
    client.ws.send(input(match, bytes));
  }
  await c.take("begin");
  const frameBytes = await c.take("frames");
  assert.deepEqual([...frameBytes.subarray(16)], [0, 0, 128, 12, 5, 17]);
  const d = await dir(4);
  d.watch({...watch, code:"0315"});
  assert.deepEqual(await d.take("frames"), frameBytes);
  assert(!b.messages.some(m => m.op === "publish"));
  c.watch({op:"exit"});
  await c.take("closed");
  const disconnected = once(d.ws, "close");
  d.ws.close();
  await disconnected;
  await a.take("crowd", m => m.count === 0);
  // Longer than the explicit leave grace. A disconnected spectator still
  // needs the terminal input from each player when it resumes.
  await delay(1150);
  assert(!a.messages.some(m => m.op === "publish"));
  c.watch({...watch, code:"0315"});
  assert.deepEqual(await c.take("frames"), frameBytes);
  const end = {type:"terminal", match, first:2, second:0, frame:2, inputs:[]};
  host.finish(end);
  guest.finish(end);
  assert.deepEqual((await c.take("end")).terminal, [2, 2, 0]);
  const score = await c.take("state", m => m.wins[0] === 1);
  assert.deepEqual(score.wins, [1,0]);
  assert(!("code" in score));
  const resumed = await dir(4);
  resumed.watch({...watch, op:"resume", match, next:3});
  assert.deepEqual((await resumed.take("end")).terminal, [2,2,0]);
  assert(!resumed.messages.some(Buffer.isBuffer));
  const expired = await dir(5);
  expired.watch({...watch, op:"resume", code:"0315", match, next:1});
  assert.deepEqual(await expired.take("end"), {op:"end", match});
  assert.equal((await expired.take("state")).phase, "waiting");
  expired.watch({op:"exit"});
  await expired.take("closed");
  assert.deepEqual((await host.take("state", m => m.phase === "waiting")).wins, [1,0]);
  host.finish(end); // Retries must not count as a second win.
  host.watch({op: "bench", pair});
  const newHost = await guest.take("state", m => m.switched && m.seat === 1);
  assert.deepEqual((await c.take("state", m => m.pair === newHost.pair && m.seat === 0)).wins, [0]);
  assert.deepEqual(newHost.wins, [0]);
  assert.equal(newHost.format, 5);
  assert.equal(newHost.stage, 4);
  const returning = await join(a, "join");
  const back = await returning.take("state");
  assert.equal(back.seat, 2);
  assert.deepEqual(back.wins, [0,1]);
  assert.deepEqual((await c.take("state", m => m.pair === back.pair)).wins, [0,1]);
  assert.deepEqual(back.ready, [false,false]);
  assert.deepEqual(back.instance, instance);
  returning.watch({op:"bench", pair:back.pair});
  await returning.take("state", m => m.seat === 0);
  const takeSeat = await join(c, "join");
  assert.deepEqual((await takeSeat.take("state")).wins,[0,0]);
  const full = await join(resumed, "join");
  await full.take("room:rejected:full");
  takeSeat.ws.close();
  await guest.take("2");
  guest.ws.close();
  await resumed.take("closed");
});

test("双方锁定后才预载开场，新观众从共同的小局起点追赶且能退回完整输入", async t => {
  const connect = await startRelay(t);
  async function member(n, advanced = true) {
    const client = await connect("rooms?watch=1");
    client.key = String(n).padStart(24, "0");
    client.watch({op:"bind", key: client.key, advanced});
    await client.take("hello");
    return client;
  }
  const a = await member(1), b = await member(2), early = await member(3);
  const seats = [];
  for (const client of [a, b]) {
    const seat = await connect("17?mode=" + (client === a ? "create" : "join") + "&roomAccess=1&finishSync=1");
    seat.ws.send("room:join:" + JSON.stringify({watch: client.key}));
    seats.push(seat);
  }
  const {instance, pair} = await seats[0].take("state", m => m.players.length === 2);
  const join = {op:"join", id:17, instance};
  early.watch(join);
  await early.take("state");
  for (const seat of seats) seat.watch({op:"setup", pair, stage:1, format:6, ready:true});
  await early.take("state", m => m.phase === "select");
  const match = 902, arena = {seed:match, map:6, fighters:[1,2], rounds:3};
  a.watch({op:"arena", pair, start:arena});
  a.ws.send("directory:ping");
  await a.take("directory:pong");
  assert(!early.messages.some(m => m.op === "preview"));
  b.watch({op:"arena", pair, start:arena});
  assert.deepEqual((await early.take("preview")).start, arena);
  for (const seat of seats) seat.finish({type:"start", match, enabled:true});
  const rng = Array(624).fill(8).join(" ");
  for (const client of [a,b]) {
    await client.take("publish");
    client.watch({op:"head", match, start:{...arena, maniacSeed:9, rng}});
    client.ws.send(input(match, [0,1,2]));
  }
  assert.equal((await early.take("begin")).round, undefined);
  await early.take("frames");
  const round = {frame:4, first:1, second:0, maniacSeed:11, rng};
  for (const client of [a,b]) {
    client.watch({op:"round", match, round});
    const packet = Buffer.alloc(15);
    packet.writeUInt32LE(match);
    packet.writeUInt32LE(3,4);
    packet.set([128, 5, 9],12);
    client.ws.send(packet);
  }
  assert.equal((await early.take("frames")).readUInt32LE(4),3);
  const late = await member(4);
  late.watch(join);
  assert.deepEqual((await late.take("begin")).round, round);
  const suffix = await late.take("frames");
  assert.equal(suffix.readUInt32LE(4),4);
  assert.deepEqual([...suffix.subarray(12)],[5,5,9,9]);
  late.watch({...join, op:"resume", match, next:0, full:true});
  assert.equal((await late.take("begin")).round,undefined);
  assert.equal((await late.take("frames")).readUInt32LE(4),0);
  const legacy = await member(5,false);
  legacy.watch(join);
  assert.equal((await legacy.take("begin")).round,undefined);
  assert.equal((await legacy.take("frames")).readUInt32LE(4),0);
  assert(!early.messages.some(m=>m.op==="begin"));
});

test("观战校验分歧只中止观战，原对局仍按选手终局裁定", { timeout: 15000 }, async t => {
  const connect = await startRelay(t);
  const viewers = [], seats = [];
  for (let i = 1; i <= 3; i++) {
    const directory = await connect("rooms?watch=1");
    const key = String(i).padStart(24, "0");
    directory.watch({op: "bind", key});
    await directory.take("hello");
    viewers.push(directory);
    if (i === 3) break;
    const seat = await connect("33?roomAccess=1&finishSync=1&diagnostics=1");
    seat.ws.send("room:join:" + JSON.stringify({watch: key}));
    seats.push(seat);
  }
  const {instance, pair} = await seats[0].take("state", m => m.players.length === 2);
  const spectator = viewers[2];
  spectator.watch({op:"join", id:33, instance});
  await spectator.take("state");
  const match = 200;
  for (const p of seats) {
    p.watch({op:"setup", pair, stage:0, format:1, ready:true});
    p.finish({type:"start", match, enabled:true});
  }
  for (const publisher of viewers.slice(0,2)) {
    await publisher.take("publish");
    publisher.watch({op:"head", match, start:{seed:match, map:1, fighters:[1,4], rounds:1,
      maniacSeed:9, rng:Array(624).fill(5).join(" ")}});
    publisher.ws.send(input(match, [0,1,2]));
  }
  await spectator.take("frames");
  // Different confirmed digests at frame 60, after a valid common prefix.
  for (let i = 0; i < 2; i++) {
    const packet = input(match, Array(58).fill(3), 70 + i);
    packet.writeUInt32LE(3, 4);
    viewers[i].ws.send(packet);
  }
  assert.deepEqual(await spectator.take("end"), {op:"end", match});
  for (const p of seats) p.finish({type:"terminal", match, frame:60, first:0, second:1, inputs:[]});
  for (const p of seats) {
    const result = await p.take("state", m => m.wins?.[1] === 1);
    assert.deepEqual(result.wins, [0,1]);
    assert.equal(result.phase, "waiting");
    assert.equal(p.ws.readyState, WebSocket.OPEN);
  }
});

test("大厅和观众同步人数，开启密码清退观众并撤销断线重连资格", {timeout: 15000}, async t => {
  const connect = await startRelay(t);
  async function member(n) {
    const d = await connect("rooms?watch=1");
    d.key = String(n).padStart(24, "0");
    d.watch({op: "bind", key: d.key});
    await d.take("hello");
    return d;
  }
  const a = await member(1), b = await member(2), c = await member(3), d = await member(4);
  const host = await connect("42?mode=create&roomAccess=1&finishSync=1&diagnostics=1");
  host.ws.send("room:join:" + JSON.stringify({watch: a.key}));
  const {instance, pair} = await host.take("state");
  const watch = {op: "join", id: 42, instance};
  for (const viewer of [b, c, d]) {
    viewer.watch(watch);
    await viewer.take("state");
  }
  await b.take("state", m => m.count === 3);
  const closed = once(d.ws, "close");
  d.ws.close();
  await closed;
  await c.take("state", m => m.count === 2);
  const list = await connect("rooms");
  const room = (await list.take("directory")).rooms[0];
  assert.equal(room.count, 2);
  host.ws.send('room:password:{"enabled":true,"code":"0315"}');
  await host.take('room:settings:{"enabled":true,"code":"0315"}');
  await b.take("closed");
  await c.take("closed");
  await a.take("crowd", m => m.count === 0);
  await list.take("directory", m => m.rooms[0]?.locked && m.rooms[0].count === 0);
  const reconnected = await member(4);
  for (const viewer of [b, c, reconnected]) {
    viewer.watch({...watch, op:"resume"});
    assert.equal((await viewer.take("rejected")).reason, "password_required");
  }
  b.watch({...watch, code:"0315"});
  assert.equal((await b.take("state", m => m.count === 1 && m.pair === pair)).seat, 0);
  await list.take("directory", m => m.rooms[0]?.count === 1);
  host.ws.send('room:password:{"enabled":true,"code":"0315"}');
  await host.take('room:settings:{"enabled":true,"code":"0315"}');
  c.watch({...watch, code:"0315"});
  await b.take("state", m => m.count === 2);
  await list.take("directory", m => m.rooms[0]?.count === 2);
  assert.equal(host.ws.readyState, WebSocket.OPEN);
  assert(!b.messages.some(m => m.op === "closed"));
});

test("观众上场立即按选手操作，选线期间能取消准备，线路就绪后才选人", {timeout: 15000}, async t => {
  const connect = await startRelay(t);
  const member = async n => {
    const directory = await connect("direct/rooms?watch=1");
    const key = String(n).padStart(24, "0");
    directory.watch({op: "bind", key});
    await directory.take("hello");
    return {directory, async play() {
    const seat = await connect("direct/61?roomAccess=1&finishSync=1&rtc=1&rtcResume=1&diagnostics=1");
      seat.ws.send("room:join:" + JSON.stringify({watch:key}));
      return seat;
    }};
  };
  const first = await member(1), second = await member(2);
  const host = await first.play();
  const {instance} = await host.take("state");
  second.directory.watch({op:"join", id:61, instance});
  await second.directory.take("state", m => m.seat === 0);
  const guest = await second.play();
  const assigned = await guest.take("state", m => m.seat === 2);
  assert.equal(assigned.count, 0);
  assert.equal(assigned.players.length, 2);
  const setup = {op:"setup", pair:assigned.pair, stage:1, format:2, ready:true};
  host.watch(setup);
  guest.watch(setup);
  const early = await guest.take("state", m => m.ready.every(Boolean));
  assert.equal(early.phase, "waiting");
  guest.watch({...setup, ready:false});
  await guest.take("state", m => m.ready[0] && !m.ready[1]);
  guest.watch(setup);
  await guest.take("state", m => m.ready.every(Boolean));
  assert(!guest.messages.includes("4"));
  for (const peer of [host,guest]) {
    const start = peer.messages.find(m => typeof m === "string" && m.startsWith("rtc:start:"));
    const round = JSON.parse(start.slice(10)).negotiationStartedAt;
    peer.ws.send("rtc:round:" + round + ":ready");
  }
  await guest.take("4");
  for (const peer of [host,guest]) await peer.take("state", m => m.phase === "select");
});
