import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { issuePath, startPartyServer } from "./netplay-party-server.mjs";

const secret = randomBytes(32).toString("hex");
const room = 543;

test("same-origin reads require a scoped ticket, trusted proxy, fetch metadata and the right version", {timeout: 10000}, async t => {
  const root = mkdtempSync(join(tmpdir(), "kai-party-origin-"));
  const env = {KAI_PARTY_PORT: "0", KAI_PARTY_WORK: "53", KAI_PARTY_SECRET: secret, KAI_PARTY_OWNER: "owner",
    KAI_PARTY_ORIGIN: "https://game.example", KAI_PARTY_DB: join(root, "party.sqlite")};
  const server = await startPartyServer(env);
  t.after(async () => {
    await server.close();
    rmSync(root, {recursive: true, force: true});
  });
  const read = issuePath(env, "alice", room, "read", 0, 8);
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
});
