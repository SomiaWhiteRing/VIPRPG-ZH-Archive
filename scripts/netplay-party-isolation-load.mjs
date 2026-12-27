// node scripts/netplay-party-isolation-load.mjs
// Loopback only. One Node process includes both WS endpoints and a fresh SQLite
// database. Numbers describe this run, not production capacity or SQL throughput.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync, rmSync} from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {monitorEventLoopDelay} from "node:perf_hooks";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as wait} from "node:timers/promises";
import {issueAccess, startPartyServer} from "./netplay-party-server.mjs";

const {WebSocket} = createRequire(import.meta.url)("ws");
const dir = mkdtempSync(join(tmpdir(), "kai-records-mixed-"));
const env = {KAI_PARTY_PORT: "0", KAI_PARTY_SECRET: randomBytes(32).toString("hex"),
  KAI_PARTY_DB: join(dir, "load.sqlite")};
const sockets = new Set();
const rounds = 120, interval = 100, attempts = 64, batch = 10;
const records = {scope: "records", id: 1};
const extra = [{scope: "map", id: 7, rules: 1}, {scope: "table", id: 7, rules: 1}];
let server;

function seed() {
  const db = new DatabaseSync(env.KAI_PARTY_DB);
  try {
    db.exec(`WITH RECURSIVE sample(i) AS (
        VALUES (1) UNION ALL SELECT i+1 FROM sample WHERE i<1024
      ) INSERT INTO party_scores(scope, owner, board, score)
        SELECT 'v2/1/1', 'v2/1/member' || i, 1, i FROM sample`);
  } finally {
    db.close();
  }
}

function connect(ticket, {scope, id}) {
  const url = "ws://127.0.0.1:" + server.port + ticket + id + "?kaiParty=1&roomAccess=1&kaiDomain=" + scope;
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {origin: "http://127.0.0.1:3000", perMessageDeflate: false});
    sockets.add(socket);
    let serial = 0;
    const pending = new Map(), updates = new Map();
    function call(name, ...args) {
      if (socket.readyState !== 1) throw Error("Closed " + scope);
      return new Promise((done, fail) => {
        pending.set(++serial, {done, fail});
        socket.send(JSON.stringify({op: "call", name, args, serial}));
      });
    }
    socket.on("open", () => socket.send(JSON.stringify({op: "link", scope})));
    socket.on("message", bytes => {
      const packet = JSON.parse(bytes);
      if (packet.op === "error" && packet.error === 10 && scope === "records") return resolve(null);
      if (packet.op === "linked") return resolve({socket, call, updates});
      if (packet.op === "update") return updates.set(packet.name, packet.values);
      if (packet.op === "drain") return socket.send(JSON.stringify({op: "ack", id: packet.id}));
      assert.equal(packet.op, "answer");
      pending.get(packet.serial).done(packet.result);
      pending.delete(packet.serial);
    });
    socket.on("error", reject);
    socket.on("close", () => {
      sockets.delete(socket);
      const failure = Error("Early close in " + scope);
      for (const task of pending.values()) task.fail(failure);
      reject(failure);
    });
  });
}

function summary(samples) {
  samples.sort((a,b) => a-b);
  return {ok: samples.length, p95Ms: +samples[Math.ceil(0.95 * samples.length) - 1].toFixed(3)};
}

async function measure() {
  const ticket = issueAccess(env, "busy", [records, ...extra]);
  const results = await Promise.all(Array.from({length: attempts}, () => connect(ticket, records)));
  const refused = results.filter(peer => peer === null).length;
  const clients = results.filter(Boolean);
  assert.ok(clients.length);
  // The saturated identity also owns one ordinary map and table connection.
  const visitor = issueAccess(env, "visitor", [records, ...extra]);
  const normal = await connect(visitor, records);
  const [maps, tables] = await Promise.all(extra.map(t => Promise.all([connect(ticket,t), connect(visitor,t)])));
  for (const m of maps) assert.deepEqual(await m.call("map enter", 7, 1, 8, 1, 8), [1]);
  for (const t of tables) assert.deepEqual(await t.call("table open", 7, 2, 2, 1), [1]);
  assert.deepEqual(await tables[0].call("table auto", 10, 1, 3), [1]);

  const counts = new Map(clients.map(peer => [peer, {reads: 0, limited: 0}]));
  const rank = [], map = [], table = [];
  const lag = monitorEventLoopDelay({resolution: 5});
  lag.enable();
  const start = performance.now();
  for (let i = 0; i < rounds; i++) {
    await wait(Math.max(0, start + i * interval - performance.now()));
    const t = performance.now();
    const jobs = [];
    for (const peer of clients) for (let k = 0; k < batch; k++) {
      jobs.push(peer.call("rank read", 1, 1, 1024).then(row => {
        const count = counts.get(peer);
        if (row[0] === -10) {
          assert.deepEqual(row, [-10]);
          count.limited++;
        } else {
          assert.deepEqual(row, [1, 1, 1]);
          count.reads++;
        }
      }));
    }
    if (i % 4 === 0) jobs.push(normal.call("rank read", 1, 1, 1024).then(row => {
      assert.deepEqual(row, [1, 1, 1]);
      rank.push(performance.now() - t);
    }));
    const seat = i % 2;
    jobs.push(maps[seat].call("map cas", 7, i, i+1).then(row => {
      assert.deepEqual(row, [1, 1, i+1]);
      map.push(performance.now() - t);
    }));
    jobs.push(tables[seat].call("table play", i+1, 2, i).then(row => {
      assert.deepEqual(row, [1]);
      table.push(performance.now() - t);
    }));
    await Promise.all(jobs);
    const end = performance.now() + 2000;
    while (maps.some(p => p.updates.get("keys")?.[1] !== i+1) ||
           tables.some(p => p.updates.get("event")?.[0] !== i+1)) {
      assert.ok(performance.now() < end, "Missing map or table delivery");
      await wait(1);
    }
    for (const p of tables) assert.deepEqual(p.updates.get("event"), [i+1, seat+1, 2, i, i, 1]);
  }
  lag.disable();
  const elapsedMs = Math.round(performance.now() - start);
  const reads = [...counts.values()].reduce((n,c) => n + c.reads, 0);
  const limited = [...counts.values()].reduce((n,c) => n + c.limited, 0);
  console.log(JSON.stringify({elapsedMs, attempts, admitted: clients.length, refused,
    reads, limited, rank: summary(rank), map: summary(map), table: summary(table),
    eventLoopP95Ms: lag.percentile(95) / 1e6}));
  assert.equal(reads + limited, clients.length * batch * rounds);
  assert.equal(clients.length, 2);
  assert.equal(refused, 62, "Each excess connection must return capacity error 10");
  for (const count of counts.values()) {
    assert.equal(count.reads + count.limited, batch * rounds);
    assert.ok(count.reads > 0 && count.limited > 0, "Both accepted sockets must see successes and explicit limits");
  }
  assert.equal(rank.length, 30);
  assert.equal(map.length, rounds);
  assert.equal(table.length, rounds);
  assert.equal(server.metrics().limited, 0, "Transport must remain within budget");
}

try {
  server = await startPartyServer(env);
  seed();
  await measure();
} finally {
  for (const socket of sockets) socket.terminate();
  await server?.close();
  rmSync(dir, {recursive: true, force: true});
}
