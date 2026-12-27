// Run with: node --import tsx --test scripts/netplay-party-scan.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { LcfReferenceScan, PartyRoomScan } from "../lib/archive/lcf-reference-scan";
import { applyPartyReview, detectEasyRpgConfig } from "../lib/archive/easyrpg-config";

const encode = (text: string) => [...new TextEncoder().encode(text)];
function integer(n: number): number[] {
  return n < 128 ? [n] : [...integer(n >>> 7).map(v => v | 128), n & 127];
}
const block = (value: number[]) => [...integer(value.length), ...value];
const array = (field: number, record: number[]) => [field, ...block([1, 1, ...record, 0])];
function fixture(text: string, code = 12410, database = false) {
  const commands = block([...integer(code), 0, ...block(encode(text)), 0, 0, 0, 0, 0]);
  return new Uint8Array(database
    ? [...block(encode("LcfDataBase")), ...array(25, [22, ...commands]), 0]
    : [...block(encode("LcfMapUnit")), ...array(81, array(5, [52, ...commands])), 0]);
}
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const good = fixture("@netplay party open 1..6");
const status = fixture("@netplay party status 4");

test("only verified map and database comment requests count, including continuation lines", () => {
  for (const [line, wanted] of [
    ["open 1..6", true], ["create 3 4", true], ["\t join\t2", true], ["\u00a0open 1", true],
    ["join", false], ["status 1", false], ["open 0", false], ["open 1..7", false],
    ["open 1..1", false], ["create 2147483648", false], ["join 1.2", false],
    ["open " + " ".repeat(250) + "1", false],
  ] as const) {
    for (const database of [true, false]) {
      for (const code of [12410, 22410, 10110]) {
        const path = database ? "RPG_RT.LDB" : "Map0123.lmu";
        const bytes = fixture("@netplay party " + line, code, database);
        const observed = new LcfReferenceScan([], () => false, () => undefined).consume(path, bytes);
        const scan = new PartyRoomScan();
        scan.consume(path, bytes, digest(bytes));
        const expected = wanted && code !== 10110;
        assert.equal(observed, expected);
        assert.equal(scan.result, expected ? "yes" : "no", line);
      }
    }
  }
});

test("cheap probe skips status-only files and accepts the last real request", () => {
  const scan = new PartyRoomScan(undefined, { steps: 1100 });
  for (let i = 1; i <= 1000; i++) {
    const bytes = fixture("@netplay party status " + i);
    scan.consume("Map" + String(i).padStart(4, "0") + ".lmu", bytes, digest(bytes));
  }
  scan.consume("other/Map0001.lmu", good, digest(good));
  assert.equal(scan.result, "no");
  scan.consume("Map1001.lmu", good, digest(good));
  assert.equal(scan.result, "yes");
});

test("the archive shares one budget, with no unverified fallback or negative caching on exhaustion", () => {
  const cache = new Map<string, boolean>();
  const first = new PartyRoomScan(cache, { steps: 1 });
  first.consume("Map0001.lmu", status, digest(status));
  assert.equal(first.result, "no");
  first.consume("Map0002.lmu", good, digest(good));
  assert.equal(first.result, "unknown");
  assert.equal(cache.size, 1);
  const retry = new PartyRoomScan(cache, { bytes: good.length });
  retry.consume("Map0001.lmu", status, digest(status));
  retry.consume("Map0002.lmu", good, digest(good));
  assert.equal(retry.result, "yes");
  const reused = new PartyRoomScan(undefined, { steps: 0 });
  const resources = new LcfReferenceScan([], () => false, () => undefined);
  reused.consume("Map0002.lmu", good, digest(good), resources.consume("Map0002.lmu", good));
  assert.equal(reused.result, "yes");
  for (const limits of [{ bytes: good.length - 1 }, { milliseconds: 0 }, { steps: 3 }]) {
    const scan = new PartyRoomScan(undefined, limits);
    scan.consume("Map0001.lmu", good, digest(good));
    assert.equal(scan.result, "unknown");
  }
});

test("an incomplete candidate is never proof, and a later valid file can resolve the archive", () => {
  const scan = new PartyRoomScan();
  const bad = good.slice(0, -1);
  scan.consume("Map0001.lmu", bad, digest(bad));
  assert.equal(scan.result, "unknown");
  scan.consume("Map0002.lmu", good, digest(good));
  assert.equal(scan.result, "yes");
  const wrongMagic = new PartyRoomScan();
  wrongMagic.consume("RPG_RT.ldb", good, digest(good));
  assert.equal(wrongMagic.result, "unknown");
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
