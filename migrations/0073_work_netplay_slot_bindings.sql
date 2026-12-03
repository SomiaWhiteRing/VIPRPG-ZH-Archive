CREATE TABLE work_netplay_slot_bindings (
  work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  slot_key TEXT NOT NULL,
  space_id INTEGER NOT NULL REFERENCES netplay_spaces(id),
  PRIMARY KEY (work_id, slot_key)
) WITHOUT ROWID;

CREATE INDEX work_netplay_slot_bindings_space ON work_netplay_slot_bindings(space_id, work_id);
