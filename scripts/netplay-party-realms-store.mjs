// Only the standalone process passes a SQLite handle. Keep the new namespaces
// distinct from the v1 save format even when the author uses the same IDs.
// Coordinates, active party instances and time-derived positions are not saves.
const full = () => { throw new RangeError("Realm storage full"); };
const check = ok => { if (!ok) full(); };

export function realmsStore(db, work, roomVersions) {
  check(typeof work === "string" && work.length && Number.isInteger(roomVersions) &&
    roomVersions >= 1 && roomVersions <= 128);
  db.exec(`
    CREATE TABLE IF NOT EXISTS kai_realms (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      creator TEXT NOT NULL, born INTEGER NOT NULL, blueprint TEXT NOT NULL,
      PRIMARY KEY(work,room,rules)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS kai_realm_hits (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      zone INTEGER NOT NULL, monster INTEGER NOT NULL, hp INTEGER NOT NULL,
      origin INTEGER NOT NULL, revision INTEGER NOT NULL, last_hit INTEGER NOT NULL,
      PRIMARY KEY(work,room,rules,zone,monster)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS kai_realm_wallets (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      account TEXT NOT NULL, balance INTEGER NOT NULL,
      PRIMARY KEY(work,room,rules,account)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS kai_realm_claims (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      area INTEGER NOT NULL, chest INTEGER NOT NULL, subject TEXT NOT NULL,
      PRIMARY KEY(work,room,rules,area,chest,subject)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS kai_realm_values (
      work TEXT NOT NULL, room INTEGER NOT NULL, rules INTEGER NOT NULL,
      key INTEGER NOT NULL, value INTEGER NOT NULL,
      PRIMARY KEY(work,room,rules,key)
    ) WITHOUT ROWID;
  `);

  // Both protocol versions use the same single writer. Include old rows in the
  // v2 allowance and vice versa, without attaching any triggers to a restored
  // backup or requiring an older binary to understand these new tables.
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  function sharedQuota(oldTable, table, cap, suffix, match = "work=NEW.work", ignore = "") {
    const both = !!exists.get(oldTable);
    const tables = both ? [oldTable, table] : [table];
    const combined = tables.map(t => "(SELECT COUNT(*) FROM " + t + (match === "1" ? "" : " WHERE " + match) + ")").join("+");
    for (const t of tables) {
      // Table names and expressions are static, cap is a validated integer.
      const name = "budget_" + t + "_" + suffix;
      db.exec(`DROP TRIGGER IF EXISTS temp.${name};
        CREATE TEMP TRIGGER ${name} BEFORE INSERT ON ${t}
        WHEN ${ignore ? "NOT EXISTS (SELECT 1 FROM " + t + " WHERE " + ignore + ") AND " : ""}
            (${combined}) >= ${cap}
        BEGIN SELECT RAISE(ABORT,'Realm storage full'); END;`);
    }
  }
  const scope = "work=NEW.work AND room=NEW.room AND rules=NEW.rules";
  sharedQuota("party_worlds", "kai_realms", 128, "worlds");
  sharedQuota("party_worlds", "kai_realms", roomVersions, "versions", "work=NEW.work AND room=NEW.room");
  sharedQuota("party_balances", "kai_realm_wallets", 65536, "wallets", "work=NEW.work", scope + " AND account=NEW.account");
  sharedQuota("party_values", "kai_realm_values", 65536, "keys", "1", scope + " AND key=NEW.key");

  const where = " WHERE work=? AND room=? AND rules=?";
  const blueprint = db.prepare("SELECT creator,born,blueprint FROM kai_realms" + where);
  const publish = db.prepare("INSERT INTO kai_realms VALUES (?,?,?,?,?,?)");
  const blows = db.prepare("SELECT zone,monster,hp,origin,revision,last_hit AS lastHit FROM kai_realm_hits" + where);
  const hit = db.prepare("INSERT OR REPLACE INTO kai_realm_hits VALUES (?,?,?,?,?,?,?,?,?)");
  const funds = db.prepare("SELECT balance FROM kai_realm_wallets" + where + " AND account=?");
  const pay = db.prepare("INSERT OR REPLACE INTO kai_realm_wallets VALUES (?,?,?,?,?)");
  const claimed = db.prepare("SELECT 1 FROM kai_realm_claims" + where + " AND area=? AND chest=? AND subject=?");
  const count = db.prepare("SELECT COUNT(*) AS n FROM kai_realm_claims" + where);
  const claim = db.prepare("INSERT INTO kai_realm_claims VALUES (?,?,?,?,?,?)");
  const progress = db.prepare("SELECT key,value FROM kai_realm_values" + where);
  const put = db.prepare("INSERT OR REPLACE INTO kai_realm_values VALUES (?,?,?,?,?)");
  const remove = db.prepare("DELETE FROM kai_realm_values" + where + " AND key=?");
  const keys = w => [work, w.id, w.rules];

  return {
    read(id, rules) {
      const row = blueprint.get(work, id, rules);
      if (!row) return null;
      const design = JSON.parse(row.blueprint);
      return {design, born: row.born, hits: blows.all(work, id, rules),
        values: new Map(progress.all(work, id, rules).map(r => [r.key, r.value]))};
    },
    publish(draft, creator, now) {
      const args = keys(draft);
      const text = JSON.stringify(draft.design);
      const saved = blueprint.get(...args);
      if (saved) return saved.creator === creator && saved.blueprint === text;
      publish.run(...args, creator, now, text);
      return true;
    },
    wallet: (w, user) => funds.get(...keys(w), user)?.balance ?? 0,
    opened: (w, box) => !!claimed.get(...keys(w), ...box),
    update(w, key, value) {
      if (value) put.run(...keys(w), key, value);
      else remove.run(...keys(w), key);
    },
    // No durable mutation is made visible in memory before SQLite succeeds.
    // A hit touches one compact monster row, never the entire blueprint.
    save(w, actor, balance, damage, box) {
      const args = keys(w);
      const reward = balance !== actor.balance;
      if (!damage && !box && !reward) return;
      db.exec("BEGIN IMMEDIATE");
      try {
        if (damage) {
          const {zone, monster, hp, origin, revision, lastHit} = damage;
          hit.run(...args, zone, monster, hp, origin, revision, lastHit);
        }
        if (box) {
          check(count.get(...args).n < 4096);
          claim.run(...args, ...box);
        }
        if (reward) pay.run(...args, actor.peer.account, balance);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
