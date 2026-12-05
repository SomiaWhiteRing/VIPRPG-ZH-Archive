ALTER TABLE public_document_revision ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public_document_revision ADD COLUMN profile_sources_revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE profile_page_revisions(user_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);

-- Existing catalog_revision covers publication, audience, filters and uploader links.
-- Only fields actually stored in public card summaries invalidate this generation.
CREATE TRIGGER library_works_update AFTER UPDATE OF original_title,chinese_title ON works BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_archive_versions_update AFTER UPDATE OF manifest_sha256,is_current,uses_shared_player,embedded_player_size_bytes,total_size_bytes ON archive_versions BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_media_assets_insert AFTER INSERT ON work_media_assets BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_media_assets_update AFTER UPDATE ON work_media_assets BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_media_assets_delete AFTER DELETE ON work_media_assets BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_media_assets_update AFTER UPDATE OF blob_sha256 ON media_assets BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_external_links_insert AFTER INSERT ON work_external_links BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_external_links_update AFTER UPDATE ON work_external_links BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_external_links_delete AFTER DELETE ON work_external_links BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_staff_insert AFTER INSERT ON work_staff BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_staff_update AFTER UPDATE ON work_staff BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_staff_delete AFTER DELETE ON work_staff BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_creators_update AFTER UPDATE OF name ON creators BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_tags_insert AFTER INSERT ON work_tags BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_tags_update AFTER UPDATE ON work_tags BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_work_tags_delete AFTER DELETE ON work_tags BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_counted_user_tags_insert AFTER INSERT ON counted_user_tags BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_counted_user_tags_update AFTER UPDATE ON counted_user_tags BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
CREATE TRIGGER library_counted_user_tags_delete AFTER DELETE ON counted_user_tags BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;

-- Page owners and both ends of a changed follow get new profile generations.
CREATE TRIGGER profile_users_update AFTER UPDATE OF bio,receive_private_messages,created_at,profile_show_bio,profile_show_showcase,profile_show_friends,profile_show_favorites,profile_show_history,profile_show_catalogs,profile_show_comments,profile_show_discussions ON users BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.id AS id UNION SELECT NEW.id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_user_showcase_entries_insert AFTER INSERT ON user_showcase_entries BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT NEW.user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_user_showcase_entries_update AFTER UPDATE ON user_showcase_entries BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.user_id AS id UNION SELECT NEW.user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_user_showcase_entries_delete AFTER DELETE ON user_showcase_entries BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_user_follows_insert AFTER INSERT ON user_follows BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT NEW.follower_user_id AS id UNION SELECT NEW.followed_user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_user_follows_update AFTER UPDATE ON user_follows BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.follower_user_id AS id UNION SELECT NEW.follower_user_id AS id UNION SELECT OLD.followed_user_id AS id UNION SELECT NEW.followed_user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_user_follows_delete AFTER DELETE ON user_follows BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.follower_user_id AS id UNION SELECT OLD.followed_user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_events_insert AFTER INSERT ON timeline_events BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT NEW.user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_events_update AFTER UPDATE ON timeline_events BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.user_id AS id UNION SELECT NEW.user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_events_delete AFTER DELETE ON timeline_events BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT OLD.user_id AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_event_face_emojis_insert AFTER INSERT ON timeline_event_face_emojis BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=NEW.content_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_event_face_emojis_update AFTER UPDATE ON timeline_event_face_emojis BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=OLD.content_id) AS id UNION SELECT (SELECT user_id FROM timeline_events WHERE id=NEW.content_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_event_face_emojis_delete AFTER DELETE ON timeline_event_face_emojis BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=OLD.content_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_status_likes_insert AFTER INSERT ON timeline_status_likes BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=NEW.event_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_status_likes_update AFTER UPDATE ON timeline_status_likes BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=OLD.event_id) AS id UNION SELECT (SELECT user_id FROM timeline_events WHERE id=NEW.event_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_status_likes_delete AFTER DELETE ON timeline_status_likes BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=OLD.event_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_status_replies_insert AFTER INSERT ON timeline_status_replies BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=NEW.event_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_status_replies_update AFTER UPDATE ON timeline_status_replies BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=OLD.event_id) AS id UNION SELECT (SELECT user_id FROM timeline_events WHERE id=NEW.event_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_timeline_status_replies_delete AFTER DELETE ON timeline_status_replies BEGIN
  INSERT INTO profile_page_revisions SELECT id,1 FROM (SELECT (SELECT user_id FROM timeline_events WHERE id=OLD.event_id) AS id) WHERE id IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER profile_forum_source_insert AFTER INSERT ON forum_document_revisions BEGIN UPDATE public_document_revision SET profile_sources_revision=profile_sources_revision+1 WHERE id=1; END;
CREATE TRIGGER profile_forum_source_update AFTER UPDATE ON forum_document_revisions BEGIN UPDATE public_document_revision SET profile_sources_revision=profile_sources_revision+1 WHERE id=1; END;
CREATE TRIGGER profile_forum_source_delete AFTER DELETE ON forum_document_revisions BEGIN UPDATE public_document_revision SET profile_sources_revision=profile_sources_revision+1 WHERE id=1; END;
