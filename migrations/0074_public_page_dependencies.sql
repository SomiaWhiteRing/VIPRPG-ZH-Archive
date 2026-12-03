-- The public document clock already covers catalog, profile and artwork changes.
ALTER TABLE public_document_revision ADD COLUMN replay_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public_document_revision ADD COLUMN shared_display_revision INTEGER NOT NULL DEFAULT 0;
-- Keep at most one exact total per filter; successive snapshots replace it.
CREATE TABLE netplay_replay_page_counts (
  filter_key TEXT PRIMARY KEY, generation INTEGER NOT NULL, snapshot INTEGER NOT NULL, total INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE forum_document_revisions(topic_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TRIGGER page_forum_topics_insert AFTER INSERT ON forum_topics BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT NEW.id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_topics_update AFTER UPDATE ON forum_topics BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT OLD.id AS id UNION SELECT NEW.id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_topics_delete AFTER DELETE ON forum_topics BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT OLD.id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_posts_insert AFTER INSERT ON forum_posts BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT NEW.topic_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_posts_update AFTER UPDATE ON forum_posts BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT OLD.topic_id AS id UNION SELECT NEW.topic_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_posts_delete AFTER DELETE ON forum_posts BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT OLD.topic_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_topic_tags_insert AFTER INSERT ON forum_topic_tags BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT NEW.topic_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_topic_tags_update AFTER UPDATE ON forum_topic_tags BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT OLD.topic_id AS id UNION SELECT NEW.topic_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_topic_tags_delete AFTER DELETE ON forum_topic_tags BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT OLD.topic_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_images_insert AFTER INSERT ON forum_images BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=NEW.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_images_update AFTER UPDATE ON forum_images BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=OLD.post_id) AS id UNION SELECT (SELECT topic_id FROM forum_posts WHERE id=NEW.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_images_delete AFTER DELETE ON forum_images BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=OLD.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_post_likes_insert AFTER INSERT ON forum_post_likes BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=NEW.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_post_likes_update AFTER UPDATE ON forum_post_likes BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=OLD.post_id) AS id UNION SELECT (SELECT topic_id FROM forum_posts WHERE id=NEW.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_post_likes_delete AFTER DELETE ON forum_post_likes BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=OLD.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_post_comments_insert AFTER INSERT ON forum_post_comments BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=NEW.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_post_comments_update AFTER UPDATE ON forum_post_comments BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=OLD.post_id) AS id UNION SELECT (SELECT topic_id FROM forum_posts WHERE id=NEW.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_post_comments_delete AFTER DELETE ON forum_post_comments BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT topic_id FROM forum_posts WHERE id=OLD.post_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_comment_likes_insert AFTER INSERT ON forum_comment_likes BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT p.topic_id FROM forum_post_comments c JOIN forum_posts p ON p.id=c.post_id WHERE c.id=NEW.comment_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_comment_likes_update AFTER UPDATE ON forum_comment_likes BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT p.topic_id FROM forum_post_comments c JOIN forum_posts p ON p.id=c.post_id WHERE c.id=OLD.comment_id) AS id UNION SELECT (SELECT p.topic_id FROM forum_post_comments c JOIN forum_posts p ON p.id=c.post_id WHERE c.id=NEW.comment_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_forum_comment_likes_delete AFTER DELETE ON forum_comment_likes BEGIN
  INSERT INTO forum_document_revisions SELECT id,1 FROM (SELECT (SELECT p.topic_id FROM forum_post_comments c JOIN forum_posts p ON p.id=c.post_id WHERE c.id=OLD.comment_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(topic_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER page_replays_netplay_replay_catalog_insert AFTER INSERT ON netplay_replay_catalog BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_catalog_update AFTER UPDATE OF serial,match_id,started_at ON netplay_replay_catalog BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_catalog_delete AFTER DELETE ON netplay_replay_catalog BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_matches_insert AFTER INSERT ON netplay_matches BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_matches_update AFTER UPDATE OF room_json,id ON netplay_matches BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_matches_delete AFTER DELETE ON netplay_matches BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_match_seats_insert AFTER INSERT ON netplay_match_seats BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_match_seats_update AFTER UPDATE OF match_id,seat,user_id,work_id ON netplay_match_seats BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_match_seats_delete AFTER DELETE ON netplay_match_seats BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_recovery_insert AFTER INSERT ON netplay_replay_recovery BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_recovery_update AFTER UPDATE OF match_id,variables_json ON netplay_replay_recovery BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_recovery_delete AFTER DELETE ON netplay_replay_recovery BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_favorites_insert AFTER INSERT ON netplay_replay_favorites BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_favorites_update AFTER UPDATE OF user_id,match_id ON netplay_replay_favorites BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_netplay_replay_favorites_delete AFTER DELETE ON netplay_replay_favorites BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_work_netplay_slot_bindings_insert AFTER INSERT ON work_netplay_slot_bindings BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_work_netplay_slot_bindings_update AFTER UPDATE OF work_id,slot_key,space_id ON work_netplay_slot_bindings BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_work_netplay_slot_bindings_delete AFTER DELETE ON work_netplay_slot_bindings BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_works_insert AFTER INSERT ON works BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_works_update AFTER UPDATE OF id,netplay_space_id ON works BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_replays_works_delete AFTER DELETE ON works BEGIN UPDATE public_document_revision SET replay_revision=replay_revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_forum_tags_insert AFTER INSERT ON forum_tags BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_forum_tags_delete AFTER DELETE ON forum_tags BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_forum_tags_update AFTER UPDATE ON forum_tags BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_work_netplay_slot_bindings_insert AFTER INSERT ON work_netplay_slot_bindings BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_work_netplay_slot_bindings_delete AFTER DELETE ON work_netplay_slot_bindings BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_work_netplay_slot_bindings_update AFTER UPDATE ON work_netplay_slot_bindings BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_archive_web_play_revisions_insert AFTER INSERT ON archive_web_play_revisions BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_archive_web_play_revisions_delete AFTER DELETE ON archive_web_play_revisions BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_archive_web_play_revisions_update AFTER UPDATE ON archive_web_play_revisions BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_verified_web_configs_insert AFTER INSERT ON verified_web_configs BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_verified_web_configs_delete AFTER DELETE ON verified_web_configs BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER page_shared_verified_web_configs_update AFTER UPDATE ON verified_web_configs BEGIN UPDATE public_document_revision SET revision=revision+1 WHERE id=1; END;

-- A play or unrelated work edit must not evict forum topics or the entire character roster.
DROP TRIGGER public_doc_users_insert;
CREATE TRIGGER public_doc_users_insert AFTER INSERT ON users BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_users_update;
CREATE TRIGGER public_doc_users_update AFTER UPDATE OF id,status,display_name,avatar_blob_sha256,profile_show_catalogs,profile_show_favorites,profile_show_history ON users BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_users_delete;
CREATE TRIGGER public_doc_users_delete AFTER DELETE ON users BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_characters_insert;
CREATE TRIGGER public_doc_characters_insert AFTER INSERT ON characters BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_characters_update;
CREATE TRIGGER public_doc_characters_update AFTER UPDATE ON characters BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_characters_delete;
CREATE TRIGGER public_doc_characters_delete AFTER DELETE ON characters BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_default_portraits_insert;
CREATE TRIGGER public_doc_character_default_portraits_insert AFTER INSERT ON character_default_portraits BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_default_portraits_update;
CREATE TRIGGER public_doc_character_default_portraits_update AFTER UPDATE ON character_default_portraits BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_default_portraits_delete;
CREATE TRIGGER public_doc_character_default_portraits_delete AFTER DELETE ON character_default_portraits BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_face_sheet_bindings_insert;
CREATE TRIGGER public_doc_character_face_sheet_bindings_insert AFTER INSERT ON character_face_sheet_bindings BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_face_sheet_bindings_update;
CREATE TRIGGER public_doc_character_face_sheet_bindings_update AFTER UPDATE ON character_face_sheet_bindings BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_face_sheet_bindings_delete;
CREATE TRIGGER public_doc_character_face_sheet_bindings_delete AFTER DELETE ON character_face_sheet_bindings BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_material_counts_insert;
CREATE TRIGGER public_doc_character_material_counts_insert AFTER INSERT ON character_material_counts BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_material_counts_update;
CREATE TRIGGER public_doc_character_material_counts_update AFTER UPDATE ON character_material_counts BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_material_counts_delete;
CREATE TRIGGER public_doc_character_material_counts_delete AFTER DELETE ON character_material_counts BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_portrait_refs_insert;
CREATE TRIGGER public_doc_character_portrait_refs_insert AFTER INSERT ON character_portrait_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_portrait_refs_update;
CREATE TRIGGER public_doc_character_portrait_refs_update AFTER UPDATE ON character_portrait_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_character_portrait_refs_delete;
CREATE TRIGGER public_doc_character_portrait_refs_delete AFTER DELETE ON character_portrait_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_face_sheets_insert;
CREATE TRIGGER public_doc_face_sheets_insert AFTER INSERT ON face_sheets BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_face_sheets_update;
CREATE TRIGGER public_doc_face_sheets_update AFTER UPDATE ON face_sheets BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_face_sheets_delete;
CREATE TRIGGER public_doc_face_sheets_delete AFTER DELETE ON face_sheets BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_blobs_insert;
CREATE TRIGGER public_doc_blobs_insert AFTER INSERT ON blobs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_blobs_update;
CREATE TRIGGER public_doc_blobs_update AFTER UPDATE OF status,public_at,content_type_hint,size_bytes ON blobs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_blobs_delete;
CREATE TRIGGER public_doc_blobs_delete AFTER DELETE ON blobs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_face_emoji_refs_insert;
CREATE TRIGGER public_doc_face_emoji_refs_insert AFTER INSERT ON face_emoji_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_face_emoji_refs_update;
CREATE TRIGGER public_doc_face_emoji_refs_update AFTER UPDATE ON face_emoji_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_face_emoji_refs_delete;
CREATE TRIGGER public_doc_face_emoji_refs_delete AFTER DELETE ON face_emoji_refs BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_comments_insert;
CREATE TRIGGER public_doc_comments_insert AFTER INSERT ON comments BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_comments_update;
CREATE TRIGGER public_doc_comments_update AFTER UPDATE ON comments BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
DROP TRIGGER public_doc_comments_delete;
CREATE TRIGGER public_doc_comments_delete AFTER DELETE ON comments BEGIN UPDATE public_document_revision SET revision=revision+1,shared_display_revision=shared_display_revision+1 WHERE id=1; END;
