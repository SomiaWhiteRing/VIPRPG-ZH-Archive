import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createWorld } from "./netplay-party-world.mjs";

test("a failed reward rolls back the claim and a committed claim survives restart", t => {
  const db = new DatabaseSync(":memory:");
  let world = createWorld({db, work: "1"});
  t.after(() => { world.close(); db.close(); });
  const p = {account: "alice", zone: 5, seat: 1};
  const room = {id: 8, rules: 1, players: [p], mode: 2};
  const emit = () => {};
  const call = (name, ...args) => world.command(room, p, name, args, emit);
  world.sync(room, p, emit);
  call("arena", 20, 15, 0, 0);
  call("chest", 1, 1, 0, 1, 10);
  call("hero", 0, 0);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON party_balances BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.throws(() => call("loot", 1));
  db.exec("DROP TRIGGER fail");
  assert.deepEqual(call("opened", 1), [0]);
  assert.deepEqual(call("loot", 1), [1, 10]);

  world.close();
  world = createWorld({db, work: "1"});
  world.sync(room, p, emit);
  call("hero", 0, 0);
  assert.deepEqual(call("loot", 1), [0, 10]);
});
