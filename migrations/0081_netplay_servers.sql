CREATE TABLE netplay_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  origin TEXT NOT NULL UNIQUE
);

ALTER TABLE netplay_spaces ADD COLUMN server_id INTEGER REFERENCES netplay_servers(id);
ALTER TABLE netplay_spaces ADD COLUMN legacy_path INTEGER;
CREATE INDEX netplay_spaces_server_idx ON netplay_spaces(server_id) WHERE server_id IS NOT NULL;

-- Existing relay paths predate space IDs. Preserve both the path and the exact
-- address consumed by older Workers, signed clients and Toy.
INSERT INTO netplay_servers(name, origin)
SELECT DISTINCT '香港中继', substr(external_endpoint, 1, instr(external_endpoint, '/api/') - 1)
FROM netplay_spaces
WHERE external_endpoint GLOB 'https://netplay-hk.viprpg.org/api/netplay/v1/[1-9]*/auto/'
   OR external_endpoint GLOB 'https://netplay-hk-staging.viprpg.org/api/netplay/v1/[1-9]*/auto/';

UPDATE netplay_spaces AS s
SET server_id=r.id, legacy_path=CAST(substr(s.external_endpoint, length(r.origin || '/api/netplay/v1/') + 1) AS INTEGER)
FROM netplay_servers AS r
WHERE s.external_endpoint = r.origin || '/api/netplay/v1/' ||
  CAST(substr(s.external_endpoint, length(r.origin || '/api/netplay/v1/') + 1) AS INTEGER) || '/auto/';

-- Keep the read path (including the old archive API) independent of server
-- management. The relay verifies the same offset against the signed space ID.
CREATE VIEW netplay_server_routes AS
SELECT s.id, r.origin || '/api/netplay/v1/' || coalesce(s.legacy_path, 1000000 + s.id) || '/auto/' AS endpoint
FROM netplay_spaces s JOIN netplay_servers r ON r.id=s.server_id;

CREATE TRIGGER netplay_space_server_insert AFTER INSERT ON netplay_spaces
WHEN NEW.server_id IS NOT NULL BEGIN
  UPDATE netplay_spaces SET external_endpoint=(SELECT endpoint FROM netplay_server_routes WHERE id=NEW.id)
  WHERE id=NEW.id;
END;

CREATE TRIGGER netplay_space_server_change AFTER UPDATE OF server_id ON netplay_spaces BEGIN
  UPDATE netplay_spaces SET external_endpoint=(SELECT endpoint FROM netplay_server_routes WHERE id=NEW.id)
  WHERE id=NEW.id;
END;

CREATE TRIGGER netplay_server_origin_change AFTER UPDATE OF origin ON netplay_servers
WHEN NEW.origin<>OLD.origin BEGIN
  UPDATE netplay_spaces SET external_endpoint=(SELECT endpoint FROM netplay_server_routes WHERE id=netplay_spaces.id)
  WHERE server_id=NEW.id;
END;
