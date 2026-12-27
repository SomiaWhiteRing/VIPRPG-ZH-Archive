import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { issueAccess, issuePath, startPartyServer } from "./netplay-party-server.mjs";

const { WebSocket } = createRequire(import.meta.url)("ws");
const origin = "http://127.0.0.1:3000";
const secret = randomBytes(32).toString("hex");
const room = 543;
const suffix = "?kaiParty=1&roomAccess=1";

async function connect(server, path, source = origin) {
  const socket = new WebSocket("ws://127.0.0.1:" + server.port + path, {origin: source, handshakeTimeout: 3000});
  await once(socket, "open");
  const queue = [];
  let waiter;
  socket.on("message", bytes => {
    const data = JSON.parse(bytes.toString());
    if (waiter?.op === data.op) {
      waiter.ok(data);
      waiter = undefined;
    } else queue.push(data);
  });
  return {
    send: data => socket.send(JSON.stringify(data)),
    next(op) {
      const index = queue.findIndex(m => m.op === op);
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]);
      return new Promise(ok => { waiter = {op, ok}; });
    },
  };
}

test("dedicated service persists social values across restart, enforces room-scoped tickets", {timeout: 10000}, async t => {
  const root = mkdtempSync(join(tmpdir(), "kai-party-"));
  const env = {KAI_PARTY_PORT: "0", KAI_PARTY_WORK: "51", KAI_PARTY_SECRET: secret,
    KAI_PARTY_ORIGIN: origin, KAI_PARTY_DB: join(root, "party.sqlite")};
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, {recursive: true, force: true});
  });
  server = await startPartyServer(env);
  const participant = issuePath(env, "participant", room);
  const reader = issuePath(env, "observer", room, "read");
  const watch = async (rules, path = reader) => fetch(
    "http://127.0.0.1:" + server.port + path + room + "/shared?rules=" + rules + "&key=9", {headers: {Origin: origin}});
  const open = async (path, rules = 8) => {
    const client = await connect(server, path + room + suffix);
    client.send({op:"join", kind:0, rules, min:1, max:0, role:0, mode:2});
    assert.equal((await client.next("room")).phase, 2);
    return client;
  };
  await assert.rejects(connect(server, participant + room + suffix, "https://example.org"), /403/);
  await assert.rejects(connect(server, participant + "544" + suffix), /403/);
  await assert.rejects(open(reader), /403/);
  await assert.rejects(open("/api/netplay/v1/51/"), /403/);
  await assert.rejects(open(issuePath({...env, KAI_PARTY_WORK:"52"}, "participant", room)), /403/);
  await assert.rejects(open(issuePath({...env, KAI_PARTY_SECRET:secret+"x"}, "participant", room)), /403/);
  const first = await open(participant);
  const second = await open(issuePath(env, "partner", room));
  first.send({op:"cas", key:9, expected:0, value:51});
  assert.equal((await first.next("cas")).status, 1);
  assert.equal((await second.next("shared")).value, 51);
  second.send({op:"cas", key:9, expected:0, value:76});
  assert.deepEqual(await second.next("cas"), {op:"cas", key:9, status:-1, value:51});
  await server.close();
  server = await startPartyServer(env);
  assert.deepEqual(await (await watch(8)).json(), {value:51});
  assert.deepEqual(await (await watch(9)).json(), {value:0});
  assert.equal((await watch(8, "/api/netplay/v1/51/")).status, 403);
  const rejoined = await open(participant);
  assert.equal((await rejoined.next("shared")).value, 51);
  rejoined.send({op:"cas", key:9, expected:51, value:0});
  assert.equal((await rejoined.next("cas")).status, 1);
  assert.deepEqual(await (await watch(8)).json(), {value:0});
});

test("guests require explicit opt-in and a local origin", async () => {
  await assert.rejects(startPartyServer({KAI_PARTY_PORT:"0"}), /SECRET/);
  await assert.rejects(startPartyServer({KAI_PARTY_GUESTS:"1", KAI_PARTY_ORIGIN:"https://example.org"}), /loopback/);
});

test("team loot and ghost data follow signed accounts across restart, not seat numbers", {timeout: 10000}, async t => {
  const root = mkdtempSync(join(tmpdir(), "kai-party-team-"));
  const env = {KAI_PARTY_PORT: "0", KAI_PARTY_WORK: "52", KAI_PARTY_SECRET: secret, KAI_PARTY_OWNER: "original",
    KAI_PARTY_ORIGIN: "https://game.example", KAI_PARTY_DB: join(root, "party.sqlite")};
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, {recursive: true, force: true});
  });
  async function player(user, team) {
    const conn = await connect(server, issuePath(env, user, room, user === "original" ? "build" : "play", team, 9) + room + suffix, env.KAI_PARTY_ORIGIN);
    conn.send({op:"join", kind:0, rules:9, min:1, max:0, role:0, mode:2, ext:1, team:99});
    const info = await conn.next("room");
    assert.deepEqual([info.team, info.persistent, info.archive], [team, 1, 1]);
    conn.send({op:"zone", value:11, epoch:1});
    let serial = 0;
    return async (name, ...args) => {
      conn.send({op:"command", name, args, serial:++serial});
      const response = await conn.next("reply");
      assert.equal(response.serial, serial);
      return [response.status, ...response.values];
    };
  }
  server = await startPartyServer({...env, KAI_PARTY_OWNER: undefined});
  const early = await player("first", 2);
  assert.equal((await early("arena", 20, 15, 2, 3))[0], -4);
  await server.close();
  server = await startPartyServer(env);
  const stranger = await player("first", 2);
  assert.equal((await stranger("arena", 20, 15, 2, 3))[0], -4);
  const a = await player("original", 2);
  assert.equal((await a("arena", 20, 15, 2, 3))[0], 1);
  assert.equal((await a("chest", 1, 3, 3, 2, 7))[0], 1);
  await a("hero", 2, 3);
  assert.deepEqual(await a("loot", 1), [1, 1, 7]);
  await a("record", 5);
  await a("sample", 0, 2, 3, 4);
  await a("sample", 1, 1, 3, 4);
  const [published, id] = await a("publish");
  assert.equal(published, 1);
  await server.close();
  server = await startPartyServer(env);
  const b = await player("partner", 2);
  await b("hero", 2, 3);
  assert.deepEqual(await b("loot", 1), [1, 0, 0]);
  assert.deepEqual(await b("point", id, 1), [1, 1, 1, 3, 4]);
  assert.equal((await b("chest", 2, 3, 2, 2, 7))[0], -4);
  const c = await player("rival", 3);
  await c("hero", 2, 3);
  assert.deepEqual(await c("loot", 1), [1, 1, 7]);
});

test("same-origin reads require a scoped ticket, trusted proxy, fetch metadata and the right version", {timeout: 10000}, async t => {
  const root = mkdtempSync(join(tmpdir(), "kai-party-origin-"));
  const env = {KAI_PARTY_PORT: "0", KAI_PARTY_WORK: "53", KAI_PARTY_SECRET: secret, KAI_PARTY_OWNER: "owner",
    KAI_PARTY_ORIGIN: "https://game.example", KAI_PARTY_DB: join(root, "party.sqlite")};
  const server = await startPartyServer(env);
  t.after(async () => {
    await server.close();
    rmSync(root, {recursive: true, force: true});
  });
  const {request} = await import("node:http");
  const read = issuePath(env, "alice", room, "read", 0, 8);
  const play = issuePath(env, "owner", room, "play", 0, 8);
  const build = issuePath(env, "owner", room, "build", 0, 8);
  const ordinary = {host: "game.example", "x-forwarded-proto": "https",
    "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors"};
  const get = (headers, path = read, rules = 8, id = room) => new Promise((resolve, reject) => {
    const req = request({host: "127.0.0.1", port: server.port, headers,
      path: path + id + "/shared?rules=" + rules + "&key=9"}, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(await get(ordinary), 200);
  assert.equal(await get({origin: env.KAI_PARTY_ORIGIN}), 200);
  for (const fields of [{origin: "null"}, {origin: "https://other.example"}, {host: "wrong.example"},
    {"sec-fetch-site":"cross-site"}, {"sec-fetch-mode":"navigate"}, {"x-forwarded-proto":"http"}])
    assert.equal(await get({...ordinary, ...fields}), 403);
  assert.equal(await get({}), 403);
  assert.equal(await get(ordinary, "/api/netplay/v1/53/"), 403);
  assert.equal(await get(ordinary, read, 9), 403);
  assert.equal(await get(ordinary, read, 8, room + 1), 403);
  assert.throws(() => issuePath(env, "alice", room, "build", 0, 8), /OWNER/);
  assert.throws(() => issuePath(env, "alice", room), /version/);
  await assert.rejects(connect(server, play + room + suffix, ""), /403/);
  const enter = async (path, rules) => {
    const p = await connect(server, path + room + suffix, env.KAI_PARTY_ORIGIN);
    p.send({op:"join", kind:0, min:1, max:0, mode:2, role:0, ext:1, rules});
    return p;
  };
  const invalid = await enter(build, 9);
  assert.equal((await invalid.next("error")).error, 4);
  for (const [path, status] of [[play, -4], [build, 1]]) {
    const peer = await enter(path, 8);
    assert.equal((await peer.next("room")).phase, 2);
    peer.send({op:"command", name:"arena", args:[20,15,2,3], serial:1});
    assert.equal((await peer.next("reply")).status, status);
    peer.send({op:"leave"});
  }
  const resume = await connect(server, play + room + suffix, env.KAI_PARTY_ORIGIN);
  resume.send({op:"resume", token:"absent", frame:0, match:1});
  assert.ok([4, 7].includes((await resume.next("error")).error));
});

test("a signed map uses the host profile even when the first client requests one seat", {timeout: 10000}, async t => {
  const root = mkdtempSync(join(tmpdir(), "kai-map-"));
  const env = {KAI_PARTY_PORT: "0", KAI_PARTY_SECRET: secret, KAI_PARTY_DB: join(root, "map.sqlite"),
    KAI_PARTY_MAPS: JSON.stringify({7: {capacity: 3, zoneCapacity: 2, zones: {5: 1}, rules: 9}})};
  t.after(() => rmSync(root, {recursive: true, force: true}));
  await assert.rejects(startPartyServer({...env, KAI_PARTY_MAPS: '{"7":{"capacity":0}}'}), /capacity/);
  const server = await startPartyServer(env);
  try {
    async function visit(user, zone, max = 32, rules = 9) {
      const path = issueAccess(env, user, [{scope:"map",id:7,rules}]);
      const client = await connect(server, path + "7" + suffix + "&kaiDomain=map");
      client.send({op:"link", scope:"map"});
      await client.next("linked");
      client.send({op:"call", serial:1, name:"map enter", args:[7, rules, max, zone, max]});
      return (await client.next("answer")).result;
    }
    assert.deepEqual(await visit("wrongVersion", 1, 32, 10), [-3]);
    assert.deepEqual(await visit("first", 1, 1), [1]);
    assert.deepEqual(await visit("second", 1), [1]);
    assert.deepEqual(await visit("roomy", 1), [-2]);
    assert.deepEqual(await visit("third", 5), [1]);
    assert.deepEqual(await visit("fourth", 6), [-2]);
  } finally {
    await server.close();
  }
});
