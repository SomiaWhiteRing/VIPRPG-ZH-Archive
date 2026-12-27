// Optional, single-process party service. No site database, HK identity
// secret, Cloudflare binding, or production fallback is used here.
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createReadBudget, makeAsyncPlay } from "./netplay-party-async.mjs";
import { createRealms } from "./netplay-party-realms.mjs";
import { createRecords } from "./netplay-party-records.mjs";
import { createWorld } from "./netplay-party-world.mjs";
import { PartyPool } from "./netplay-party.mjs";

const { WebSocketServer } = createRequire(import.meta.url)("ws");
const validId = text => /^[1-9]\d{0,5}$/.test(text);
const validUser = text => typeof text === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(text);
const validRules = n => Number.isInteger(n) && n >= 0 && n <= 2147483647;
function options(env) {
  const url = new URL(env.KAI_PARTY_ORIGIN ?? "http://127.0.0.1:3000");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.href !== url.origin + "/" || !(url.protocol === "https:" || (local && url.protocol === "http:")))
    throw new Error("KAI_PARTY_ORIGIN must be one HTTPS origin or a local HTTP origin");
  const work = env.KAI_PARTY_WORK ?? "1";
  const port = Number(env.KAI_PARTY_PORT ?? "8790");
  const limit = Number(env.KAI_PARTY_CAPACITY ?? "32");
  if (!/^[1-9]\d{0,8}$/.test(work) || !Number.isInteger(port) || port < 0 || port > 65535 ||
      !Number.isInteger(limit) || limit < 1 || limit > 512)
    throw new Error("Invalid KAI_PARTY_WORK, KAI_PARTY_PORT or KAI_PARTY_CAPACITY");
  const roomVersions = Number(env.KAI_PARTY_ROOM_VERSIONS ?? "4");
  if (!Number.isInteger(roomVersions) || roomVersions < 1 || roomVersions > 128)
    throw new Error("Invalid KAI_PARTY_ROOM_VERSIONS");
  const rules = env.KAI_PARTY_RULES;
  if (rules !== undefined && (!/^(0|[1-9]\d{0,9})$/.test(rules) || !validRules(Number(rules))))
    throw new Error("Invalid KAI_PARTY_RULES");
  const guests = env.KAI_PARTY_GUESTS === "1";
  const secret = env.KAI_PARTY_SECRET;
  const owner = env.KAI_PARTY_OWNER;
  if (owner !== undefined && !validUser(owner)) throw new Error("Invalid KAI_PARTY_OWNER");
  if (guests && !local) throw new Error("Guest mode requires a loopback origin");
  if ((!guests || secret !== undefined) && (!secret || Buffer.byteLength(secret) < 32))
    throw new Error("Configure a dedicated KAI_PARTY_SECRET of at least 32 bytes");
  const traffic = {};
  for (const [key, name] of Object.entries({roomRate: "ROOM_PACKETS", roomBandwidth: "ROOM_BYTES",
    rate: "POOL_PACKETS", bandwidth: "POOL_BYTES"})) {
    const raw = env["KAI_PARTY_" + name];
    if (raw === undefined) continue;
    if (!Number.isSafeInteger(Number(raw)) || Number(raw) < 1) throw new Error("Invalid KAI_PARTY_" + name);
    traffic[key] = Number(raw);
  }
  const database = resolve(env.KAI_PARTY_DB ?? join(homedir(), ".kai-party", "world.sqlite"));
  return {origin: url.origin, host: url.host, https: url.protocol === "https:", local, roomVersions,
    rules: rules === undefined ? undefined : Number(rules), work, port, limit, guests, secret, database,
    owner, traffic, requireOwner: !local, prefix: "/api/netplay/v1/" + work + "/"};
}

function signature(config, payload) {
  return createHmac("sha256", config.secret)
    .update(JSON.stringify(["kai-party-1", config.origin, config.work, payload])).digest();
}

// Call only from a trusted host. No public ticket issuing endpoint exists.
export function issuePath(env, user, room, access = "play", team = 0, rules) {
  const config = options(env);
  if (rules === undefined) rules = config.rules;
  if ((!config.local || rules !== undefined || access === "build") && !validRules(rules))
    throw new Error("Specify a rule version for the ticket");
  if (access === "build" && user !== config.owner) throw new Error("Expected KAI_PARTY_OWNER");
  if (!Number.isSafeInteger(team) || team < 0 || team > 999999 || !config.secret || !validUser(user) ||
      !validId(String(room)) || !["play", "read", "build"].includes(access))
    throw new Error("Expected ticket USER ROOM [play|read|build] [TEAM] [RULES] and a server secret");
  const data = [user, Number(room), access, Date.now() + 600000, team];
  if (rules !== undefined) data.push(rules);
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return config.prefix + "identity/" + payload + "." + signature(config, payload).toString("base64url") + "/";
}

// One signed endpoint may authorize several *explicit* independent targets.
// A map ticket never confers access to a table or to records with the same ID.
export function issueAccess(env, user, targets, team = 0) {
  const config = options(env);
  if (!config.secret || !validUser(user) || !Array.isArray(targets) || !targets.length || targets.length > 16 ||
      !Number.isSafeInteger(team) || team < 0 || team > 999999) throw new Error("Invalid session");
  const seen = new Set();
  const entries = targets.map(target => {
    const {scope, id, rules, build = false} = target;
    const key = scope + "/" + id;
    if (!["map","table","realm","records","roll","lock"].includes(scope) ||
        !Number.isInteger(id) || !validId(String(id)) || seen.has(key) ||
        (scope === "records" ? id !== 1 || rules !== undefined : !validRules(rules)) ||
        typeof build !== "boolean" || (build && (scope !== "realm" || config.owner !== user))) {
      throw new Error("Invalid scope");
    }
    seen.add(key);
    return [scope,id,rules ?? null,build];
  });
  const data = [user,0,"domains",Date.now()+600000,team,entries];
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return config.prefix + "identity/" + payload + "." + signature(config,payload).toString("base64url") + "/";
}

function authorize(config, request, reading) {
  // Plain same-origin fetch can omit Origin. This server listens only on
  // loopback. The TLS terminator must replace X-Forwarded-Proto and keep Host.
  const headers = request.headers;
  const sameRead = reading && headers.origin === undefined && headers.host === config.host &&
    headers["sec-fetch-site"] === "same-origin" &&
    ["cors", "same-origin"].includes(headers["sec-fetch-mode"]) &&
    (config.https ? headers["x-forwarded-proto"] === "https" :
      !headers["x-forwarded-proto"] || headers["x-forwarded-proto"] === "http");
  if (request.method !== "GET" || (!sameRead && headers.origin !== config.origin) ||
      !request.url?.startsWith(config.prefix) || request.url.length > 2048) return;
  const url = new URL(request.url, config.origin);
  const path = url.pathname.slice(config.prefix.length);
  const match = /^(?:identity\/([\w-]+)\.([\w-]{43})\/)?([1-9]\d{0,5})(\/shared)?$/.exec(path);
  if (!url.pathname.startsWith(config.prefix) || !match || !!match[4] !== reading) return;
  if (!reading && (url.searchParams.get("kaiParty") !== "1" || url.searchParams.get("roomAccess") !== "1")) return;
  const [, payload, mac, room] = match;
  if (!payload) {
    if (config.guests && !sameRead)
      return {room: Number(room), user: "", url, grant: {rules: config.rules, init: false}};
    return;
  }
  if (!config.secret) return;
  const received = Buffer.from(mac, "base64url");
  const expected = signature(config, payload);
  if (received.length !== expected.length || !timingSafeEqual(expected, received)) return;
  const [user, boundRoom, access, expires, team = 0, boundRules] = JSON.parse(Buffer.from(payload, "base64url").toString());
  if (access === "domains") {
    if (reading || !Array.isArray(boundRules) || Date.now() >= expires || !validUser(user)) return;
    const scope = url.searchParams.get("kaiDomain");
    const target = boundRules.find(entry => entry[0] === scope && entry[1] === Number(room));
    if (!target || (target[3] && user !== config.owner)) return;
    return {room:Number(room),user,team,url,grant:{scope,records:scope === "records",
      rules:target[2] ?? undefined,init:target[3],expires}};
  }
  // Unversioned tickets are restricted to the explicit migration default
  // outside local testing. They can never initialize a persistent world.
  const rules = boundRules === undefined ? config.rules : boundRules;
  if ((!config.local || rules !== undefined) && !validRules(rules)) return;
  const init = access === "build" && validRules(boundRules) && user === config.owner;
  if (!Number.isSafeInteger(team) || team < 0 || team > 999999 || !validUser(user) || boundRoom !== Number(room) || (!init && access !== "play" && !(reading && access === "read")) ||
      !Number.isSafeInteger(expires) || Date.now() >= expires) return;
  return {room: boundRoom, user, team, url, grant: {rules, init, expires}};
}

function openWorld({database, work, owner, requireOwner, roomVersions}) {
  mkdirSync(dirname(database), {recursive: true, mode: 0o700});
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 0;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS party_values (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      key INTEGER NOT NULL, value INTEGER NOT NULL,
      PRIMARY KEY (work, room, rules, key)
    ) WITHOUT ROWID;
  `);
  const select = db.prepare("SELECT key,value FROM party_values WHERE work=? AND room=? AND rules=?");
  const find = db.prepare("SELECT value FROM party_values WHERE work=? AND room=? AND rules=? AND key=?");
  const put = db.prepare("INSERT OR REPLACE INTO party_values(work,room,rules,key,value) VALUES(?,?,?,?,?)");
  const remove = db.prepare("DELETE FROM party_values WHERE work=? AND room=? AND rules=? AND key=?");
  const size = db.prepare("SELECT count(*) AS n FROM party_values");
  const read = (room, rules, key) => find.get(work, room, rules, key)?.value ?? 0;
  const chargeRead = createReadBudget();
  const archive = makeAsyncPlay(db, work, Date.now, chargeRead);
  const world = createWorld({db, work, owner, requireOwner, roomVersions});
  const records = createRecords({db, work, chargeRead});
  let realms;
  return {
    archive, world, read, records, chargeRead,
    realms(options) {
      return realms ??= createRealms({...options,db,work,owner,roomVersions});
    },
    load: (room, rules) => new Map(select.all(work, room, rules).map(row => [row.key, row.value])),
    commit(room, rules, key, expected, value) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const agreed = read(room, rules, key) === expected;
        if (agreed) {
          if (!expected && value && size.get().n >= 65536) throw new Error("World storage full");
          if (!value) remove.run(work, room, rules, key);
          else put.run(work, room, rules, key, value);
        }
        db.exec("COMMIT");
        return agreed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close() { realms?.close(); records.close(); world.close(); archive.close(); db.close(); },
  };
}

export async function startPartyServer(env = process.env) {
  const config = options(env);
  const mapLimits = env.KAI_PARTY_MAPS === undefined ? {} : JSON.parse(env.KAI_PARTY_MAPS);
  const store = openWorld(config);
  let pool;
  try {
    pool = new PartyPool({limit: config.limit, traffic: config.traffic, mapLimits, store,
      world: store.world, archive: store.archive, batch: env.KAI_PARTY_BATCH !== "0",
      rollbackBatch: env.KAI_PARTY_ROLLBACK_BATCH !== "0", snapshots: env.KAI_PARTY_SNAPSHOTS !== "0"});
  } catch (error) {
    store.close();
    throw error;
  }
  const ws = new WebSocketServer({noServer: true, maxPayload: 2048, perMessageDeflate: false});
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    let target;
    try { target = authorize(config, request, true); } catch { /* reject malformed requests */ }
    if (!target) return response.writeHead(403).end();
    const rules = target.url.searchParams.get("rules");
    const key = target.url.searchParams.get("key");
    if (!/^(0|[1-9]\d{0,9})$/.test(rules) || Number(rules) > 2147483647 ||
        !/^(0|[1-9]\d{0,5})$/.test(key)) return response.writeHead(400).end();
    try {
      if (target.grant.rules !== undefined && target.grant.rules !== Number(rules))
        return response.writeHead(403).end();
      if (!store.chargeRead(target.user, 1))
        return response.writeHead(429, {"Retry-After": "1", "Access-Control-Allow-Origin": config.origin}).end();
      const value = store.read(target.room, Number(rules), Number(key));
      response.writeHead(200, {"Content-Type": "application/json", "Access-Control-Allow-Origin": config.origin});
      response.end(JSON.stringify({value}));
    } catch { response.writeHead(503).end(); }
  });
  server.on("upgrade", (request, socket, head) => {
    let target;
    try { target = authorize(config, request, false); } catch { /* reject malformed requests */ }
    if (!target) return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    ws.handleUpgrade(request, socket, head, client => {
      client.on("error", () => client.terminate());
      pool.connect(target.room, client, target.user, target.team, target.grant);
    });
  });
  try {
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(config.port, "127.0.0.1", ok);
    });
  } catch (error) {
    store.close();
    throw error;
  }
  return {
    port: server.address().port,
    metrics: () => ({...pool.budget.metrics, records: pool.bytes, reserved: pool.budget.reserved}),
    async close() {
      for (const client of ws.clients) client.terminate();
      await new Promise(done => ws.close(done));
      await new Promise(done => server.close(done));
      clearInterval(pool.timer);
      store.close();
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === "access") {
    console.log(issueAccess(process.env, process.argv[3], JSON.parse(process.argv[4]), Number(process.argv[5] ?? 0)));
  } else if (process.argv[2] === "ticket") {
    console.log(issuePath(process.env, process.argv[3], process.argv[4], process.argv[5], Number(process.argv[6] ?? 0),
      process.argv[7] === undefined ? undefined : Number(process.argv[7])));
  } else {
    const app = await startPartyServer();
    console.log("Kai party server listening on 127.0.0.1:" + app.port);
    let closing;
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { closing ??= app.close(); });
  }
}
