-- Replaying a known work changes its position on this user's profile.
-- First plays, favorites, notes and transfers still change public projections.
DROP TRIGGER public_doc_user_work_entries_update;
CREATE TRIGGER public_doc_user_work_entries_update AFTER UPDATE ON user_work_entries
BEGIN
  UPDATE public_document_revision SET revision=revision+1
    WHERE id=1 AND (NEW.work_id<>OLD.work_id OR NEW.user_id<>OLD.user_id
      OR NEW.last_played_at IS NULL OR OLD.last_played_at IS NULL
      OR NEW.favorited_at IS NOT OLD.favorited_at OR NEW.favorite_note IS NOT OLD.favorite_note);
  INSERT INTO profile_page_revisions(user_id,revision)
    SELECT NEW.user_id,1 WHERE changes()=0 AND NEW.last_played_at IS NOT OLD.last_played_at
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;

-- Project only the columns needed by the match statistics. SQLite updates
-- these indexes with the recording, including late recovery of start_json.
CREATE INDEX replay_stats_by_ruleset ON netplay_matches(
  COALESCE(json_extract(room_json, '$.ruleset'), '1.1.0'), id
);
CREATE INDEX replay_stats_by_match ON netplay_replay_catalog(
  match_id, started_at,
  json_extract(start_json, '$.fighters[0]'), json_extract(start_json, '$.fighters[1]'),
  json_extract(terminal_json, '$[0]'), json_extract(terminal_json, '$[1]'), json_extract(terminal_json, '$[2]')
);

CREATE INDEX work_media_cover_lookup ON work_media_assets(media_asset_id) WHERE role='cover';

-- The feed and text search use descending log IDs. A single post's history
-- instead selects an exact type and ID before paging through its changes.
CREATE INDEX idx_auth_audit_logs_community_recent ON auth_audit_logs(id DESC)
  WHERE event_type IN ('comment_edit','comment_delete','comment_moderation',
    'timeline_status_delete','timeline_moderation','timeline_reply_delete','timeline_reply_moderation')
    AND json_valid(detail_json) AND json_type(detail_json,'$.before')='object';

CREATE INDEX idx_auth_audit_logs_community_target ON auth_audit_logs (
    json_extract(detail_json,'$.targets[0].type'),
    CAST(json_extract(detail_json,'$.targets[0].id') AS INTEGER),
    id DESC
  )
  WHERE event_type IN ('comment_edit','comment_delete','comment_moderation',
    'timeline_status_delete','timeline_moderation','timeline_reply_delete','timeline_reply_moderation')
    AND json_valid(detail_json) AND json_type(detail_json,'$.before')='object';
