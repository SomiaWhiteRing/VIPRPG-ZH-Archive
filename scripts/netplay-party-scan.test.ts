// Run with: node --import tsx --test scripts/netplay-party-scan.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PartyRoomScan } from "../lib/archive/lcf-reference-scan";
import { applyPartyReview, detectEasyRpgConfig } from "../lib/archive/easyrpg-config";

const encode = (text: string) => [...new TextEncoder().encode(text)];
function integer(n: number): number[] {
  return n < 128 ? [n] : [...integer(n >>> 7).map(v => v | 128), n & 127];
}
const block = (value: number[]) => [...integer(value.length), ...value];
const array = (field: number, record: number[]) => [field, ...block([1, 1, ...record, 0])];
function fixture(text: string) {
  const commands = block([...integer(12410), 0, ...block(encode(text)), 0, 0, 0, 0, 0]);
  return new Uint8Array([...block(encode("LcfMapUnit")), ...array(81, array(5, [52, ...commands])), 0]);
}
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const good = fixture("@netplay party open 1..6");
const status = fixture("@netplay party status 4");

test("the archive shares one budget, with no unverified fallback or negative caching on exhaustion", () => {
  const cache = new Map<string, boolean>();
  const first = new PartyRoomScan(cache, { steps: 1 });
  first.consume("Map0001.lmu", status, digest(status));
  assert.equal(first.result, "no");
  first.consume("Map0002.lmu", good, digest(good));
  assert.equal(first.result, "unknown");
  const retry = new PartyRoomScan(cache, { bytes: good.length });
  retry.consume("Map0001.lmu", status, digest(status));
  retry.consume("Map0002.lmu", good, digest(good));
  assert.equal(retry.result, "yes");
});

test("pending review leaves configuration untouched and respects the original INI", async () => {
  const config = await detectEasyRpgConfig([]);
  const off = new TextEncoder().encode("[Netplay]\r\nEnabled=0\r\n");
  assert.equal(applyPartyReview(config, null, "unknown"), false);
  assert.equal(applyPartyReview(config, undefined, "unknown"), false);
  assert.equal(applyPartyReview(config, off, "unknown"), true);
  assert.equal(applyPartyReview(config, off, "yes"), true);
  assert.equal(applyPartyReview(config, undefined, "yes"), true);
  assert.equal(config.netplay, undefined);
  assert.equal(applyPartyReview(config, null, "yes"), true);
  assert.equal(config.netplay, true);
  assert.equal(applyPartyReview(config, null, "unknown"), true);
  assert.equal(config.netplay, true);
});
