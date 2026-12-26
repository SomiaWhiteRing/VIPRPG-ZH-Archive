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
import { makeAsyncPlay } from "./netplay-party-async.mjs";
import { createWorld } from "./netplay-party-world.mjs";
import { PartyPool } from "./netplay-party.mjs";

const { WebSocketServer } = createRequire(import.meta.url)("ws");
const validId = text => /^[1-9]\d{0,5}$/.test(text);
const validUser = text => typeof text === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(text);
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
  const guests = env.KAI_PARTY_GUESTS === "1";
  const secret = env.KAI_PARTY_SECRET;
  const owner = env.KAI_PARTY_OWNER;
  if (owner !== undefined && !validUser(owner)) throw new Error("Invalid KAI_PARTY_OWNER");
  if (guests && !local) throw new Error("Guest mode requires a loopback origin");
  if ((!guests || secret !== undefined) && (!secret || Buffer.byteLength(secret) < 32))
    throw new Error("Configure a dedicated KAI_PARTY_SECRET of at least 32 bytes");
  const database = resolve(env.KAI_PARTY_DB ?? join(homedir(), ".kai-party", "world.sqlite"));
  return {origin: url.origin, work, port, limit, guests, secret, database, owner, requireOwner: !local, prefix: "/api/netplay/v1/" + work + "/"};
}

function signature(config, payload) {
  return createHmac("sha256", config.secret)
    .update(JSON.stringify(["kai-party-1", config.origin, config.work, payload])).digest();
}

// Call only from a trusted host. No public ticket issuing endpoint exists.
export function issuePath(env, user, room, access = "play", team = 0) {
  const config = options(env);
  if (!Number.isSafeInteger(team) || team < 0 || team > 999999 || !config.secret || !validUser(user) || !validId(String(room)) || !["play", "read"].includes(access))
    throw new Error("Expected ticket USER ROOM [play|read] [TEAM] and a server secret");
  const data = [user, Number(room), access, Date.now() + 600000, team];
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return config.prefix + "identity/" + payload + "." + signature(config, payload).toString("base64url") + "/";
}

function authorize(config, request, reading) {
  if (request.method !== "GET" || request.headers.origin !== config.origin ||
      !request.url?.startsWith(config.prefix) || request.url.length > 2048) return;
  const url = new URL(request.url, config.origin);
  const path = url.pathname.slice(config.prefix.length);
  const match = /^(?:identity\/([\w-]+)\.([\w-]{43})\/)?([1-9]\d{0,5})(\/shared)?$/.exec(path);
  if (!url.pathname.startsWith(config.prefix) || !match || !!match[4] !== reading) return;
  if (!reading && (url.searchParams.get("kaiParty") !== "1" || url.searchParams.get("roomAccess") !== "1")) return;
  const [, payload, mac, room] = match;
  if (!payload) {
    if (config.guests) return {room: Number(room), user: "", url};
    return;
  }
  if (!config.secret) return;
  const received = Buffer.from(mac, "base64url");
  const expected = signature(config, payload);
  if (received.length !== expected.length || !timingSafeEqual(expected, received)) return;
  const [user, boundRoom, access, expires, team = 0] = JSON.parse(Buffer.from(payload, "base64url").toString());
  if (!Number.isSafeInteger(team) || team < 0 || team > 999999 || !validUser(user) || boundRoom !== Number(room) || (access !== "play" && !(reading && access === "read")) ||
      !Number.isSafeInteger(expires) || Date.now() >= expires) return;
  return {room: boundRoom, user, team, url};
}

function openWorld({database, work, owner, requireOwner}) {
  mkdirSync(dirname(database), {recursive: true, mode: 0o700});
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 1000;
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
  const archive = makeAsyncPlay(db, work);
  const world = createWorld({db, work, owner, requireOwner});
  return {
    archive, world, read,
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
    close() { world.close(); archive.close(); db.close(); },
  };
}

export async function startPartyServer(env = process.env) {
  const config = options(env);
  const store = openWorld(config);
  const pool = new PartyPool({limit: config.limit, store, world: store.world, archive: store.archive});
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
      pool.connect(target.room, client, target.user, target.team);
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
  if (process.argv[2] === "ticket") {
    console.log(issuePath(process.env, process.argv[3], process.argv[4], process.argv[5], Number(process.argv[6] ?? 0)));
  } else {
    const app = await startPartyServer();
    console.log("Kai party server listening on 127.0.0.1:" + app.port);
    let closing;
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { closing ??= app.close(); });
  }
}
