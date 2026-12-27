import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {createReadBudget, makeAsyncPlay} from "./netplay-party-async.mjs";
import {createRecords} from "./netplay-party-records.mjs";

test("old party queries and v2 use the same service and account budget, with cached playback exempt", t => {
  const db = new DatabaseSync(":memory:");
  const clock = () => 0;
  const chargeRead = createReadBudget(clock);
  const legacy = makeAsyncPlay(db, "31", clock, chargeRead);
  const records = createRecords({db, work:"31", clock, chargeRead});
  t.after(() => { legacy.close(); records.close(); db.close(); });
  const room = {id: 3, rules: 1, mode: 2};
  const reader = {account: "reader", zone: 2, grant: {records: true}};
  const prior = (name, ...args) => legacy.command(room, reader, name, args);
  prior("record", 1);
  prior("sample", 0, 2, 3, 4);
  const [id] = prior("publish");
  assert.deepEqual(prior("point", id, 0), [0, 2, 3, 4]);
  for (let i = 0; i < 14; i++) assert.deepEqual(prior("rank", 1, 1024), []);
  assert.deepEqual(records.command(reader, "rank mine", [7, 2]), [1, 0, 0, 0]);
  assert.deepEqual(records.command({...reader, account: "visitor"}, "rank read", [7, 2, 1]), [1, 0, 0]);
  assert.deepEqual(prior("point", id, 0), [0, 2, 3, 4]);
  assert.equal(prior("notes", 0), -10);
  assert.deepEqual(records.command({...reader}, "ghost find", [4, 2, 0]), [-10]);
});
