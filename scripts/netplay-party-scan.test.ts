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

const v2Requests = [
  ...["lock", "roll", "table"].flatMap(domain =>
    ["open", "create", "join"].map(op => `${domain} ${op} 2..5 > 90`)),
  ...["lock", "roll"].flatMap(domain =>
    ["watch", "replay"].map(op => `${domain} ${op} 2 5 > 90`)),
  "map enter 1..5 > 90", "build start 11..13 > 80", "build temp 1 1 2 > 80",
  "world enter 10..12 > 90", "world visit 10..12 > 90",
  "notes post 1..5 > 90", "notes read 1 2 6 > 70..72", "notes words 1..3 > 73..75",
  "notes flag 1 2 71 > 76", "notes erase 1 2 71 > 76",
  "rank submit 1..3 > 70..72", "rank read 1 2 4 > 73..75", "rank mine 1 2 > 81..84",
  "ghost publish > 70 71", "ghost find 1 2 21 > 72..74", "ghost load 1 2 73 > 75 76",
];

test("v2 entry points use the Kai input and output grammar in genuine comments only", () => {
  const negative = [
    "lock open 1..4", "roll open 1..3 > 90", "table open 1..4 > 2", "table open 1..4> 90",
    "lock watch 1..2 > 3 4", "rank mine 1..2 > 3..5 3", "rank mine 1..2 > 3..6 >",
    "world enter 1 2 0 > 70", "world enter 1..3 > 2147483648", "notes post 1..6 > 90",
    "ghost publish > 1..1", "ghost load 2..4 > 3..4", "ghost chunk 1..3 > 7", "ghost publish >",
    "rank mine 1\t2 > 3..6", "build start 1..3 > 4 x", "constructor open 1..4 > 90", "map toString 1 > 2",
  ];
  for (const input of [...v2Requests, "  lock  open  1..4  >  90 ", ...negative]) {
    for (const database of [true, false]) {
      for (const code of [12410, 22410, 10110]) {
        const path = database ? "RPG_RT.ldb" : "Map0500.lmu";
        const bytes = fixture("@netplay " + input, code, database);
        const observed = new LcfReferenceScan([], () => false, () => undefined).consume(path, bytes);
        const scan = new PartyRoomScan();
        scan.consume(path, bytes, digest(bytes));
        const expected = code !== 10110 && !negative.includes(input);
        assert.equal(observed, expected, input);
        assert.equal(scan.result, expected ? "yes" : "no", input);
      }
    }
  }
});

test("v2 local, in-session, capability and frame commands skip structural rescans", () => {
  const passive = [
    "sys has world > 2", "sys check > 10", "lock delay 5 > 90", "roll hybrid > 90", "frame active > 20",
    "match ready 5 > 90", "table play 21 24 25 > 91", "map go 11 12 > 90", "world step 41 42 > 71..73",
    "raid enter 41 > 90 91", "build publish > 90", "build key 1 > 90",
    "ghost begin 1 2 > 80", "ghost clear > 80", "ghost discard > 80",
    "ghost point 11 > 31..35", "ghost sample 11..14 > 80",
  ];
  const scan = new PartyRoomScan(undefined, { steps: 1100 });
  for (let i = 1; i <= 1000; i++) {
    const line = "@netplay " + passive[i % passive.length] + " ".repeat(Math.floor(i / passive.length));
    const bytes = fixture(line);
    scan.consume("Map" + String(i).padStart(4, "0") + ".lmu", bytes, digest(bytes));
  }
  assert.equal(scan.result, "no");
  const active = fixture("@netplay rank mine 1 2 > 81..84");
  scan.consume("Map1001.lmu", active, digest(active));
  assert.equal(scan.result, "yes");
  const truncated = active.slice(0, -1);
  const retry = new PartyRoomScan();
  retry.consume("Map1002.lmu", truncated, digest(truncated));
  assert.equal(retry.result, "unknown");
});
