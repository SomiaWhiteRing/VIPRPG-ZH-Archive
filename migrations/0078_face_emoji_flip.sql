-- Keep the original IDs and restore the parent rows before the migration commits.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE emoji_refs_0078 AS SELECT * FROM face_emoji_refs;
CREATE TABLE emoji_sequence_0078 AS SELECT seq FROM sqlite_sequence WHERE name='face_emoji_refs';
DROP TABLE face_emoji_refs;
CREATE TABLE face_emoji_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blob_sha256 TEXT NOT NULL REFERENCES blobs(sha256),
  cell_row INTEGER NOT NULL CHECK(cell_row BETWEEN 0 AND 3),
  cell_column INTEGER NOT NULL CHECK(cell_column BETWEEN 0 AND 3),
  width_px INTEGER NOT NULL CHECK(width_px BETWEEN 48 AND 192 AND width_px % 48 = 0),
  height_px INTEGER NOT NULL CHECK(height_px BETWEEN 48 AND 192 AND height_px % 48 = 0),
  flipped INTEGER NOT NULL DEFAULT 0 CHECK(flipped IN (0,1)),
  UNIQUE(blob_sha256,cell_row,cell_column,flipped),
  CHECK(cell_row * 48 < height_px AND cell_column * 48 < width_px)
);
CREATE TRIGGER face_emoji_refs_immutable BEFORE UPDATE ON face_emoji_refs
BEGIN SELECT RAISE(ABORT,'face emoji reference is immutable'); END;
INSERT INTO face_emoji_refs(id,blob_sha256,cell_row,cell_column,width_px,height_px)
SELECT id,blob_sha256,cell_row,cell_column,width_px,height_px FROM emoji_refs_0078;
DROP TABLE emoji_refs_0078;
DELETE FROM sqlite_sequence WHERE name='face_emoji_refs';
INSERT INTO sqlite_sequence(name,seq) SELECT 'face_emoji_refs',seq FROM emoji_sequence_0078;
DROP TABLE emoji_sequence_0078;
CREATE TRIGGER face_emoji_refs_require_active_blob_insert
BEFORE INSERT ON face_emoji_refs
WHEN NOT EXISTS (SELECT 1 FROM blobs WHERE sha256=NEW.blob_sha256 AND status='active')
BEGIN
  SELECT RAISE(ABORT, 'face emoji blob must be active');
END;
CREATE TRIGGER public_doc_face_emoji_refs_insert AFTER INSERT ON face_emoji_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
CREATE TRIGGER public_doc_face_emoji_refs_update AFTER UPDATE ON face_emoji_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
CREATE TRIGGER public_doc_face_emoji_refs_delete AFTER DELETE ON face_emoji_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
