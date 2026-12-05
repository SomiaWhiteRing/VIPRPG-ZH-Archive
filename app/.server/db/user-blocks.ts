import { translate } from "@/lib/i18n/core";
import type { AppRuntime } from "@/app/.server/runtime";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { HttpError } from "@/lib/http";
import type { UserBlockSettings } from "@/lib/user-blocks";
import type { RestrictedInteraction } from "@/lib/interaction-restrictions";
import { interactionRestrictionStatements } from "./interaction-restrictions";

const columns: Record<keyof UserBlockSettings, string> = {
  blockPrivateMessages: "block_private_messages", muteComments: "mute_comments",
  muteReplies: "mute_replies", muteMentions: "mute_mentions", muteLikes: "mute_likes", muteFriends: "mute_friends",
  hidePosts: "hide_posts",
};

// Expressions are supplied by the notification writers, never by request input.
export function interactionSuppressedSql(recipient: string, actor: string, kind: string, alsoMention = "0"): string {
  return `EXISTS(SELECT 1 FROM user_block_settings blocks WHERE blocks.user_id=${recipient}
    AND blocks.blocked_user_id=${actor} AND CASE ${kind}
      WHEN 'comment' THEN blocks.mute_comments WHEN 'reply' THEN blocks.mute_replies
      WHEN 'mention' THEN blocks.mute_mentions
      WHEN 'like' THEN blocks.mute_likes WHEN 'friend' THEN blocks.mute_friends ELSE 0 END=1
      AND (COALESCE(${alsoMention},0)=0 OR blocks.mute_mentions=1))`;
}

export async function readUserBlockSettings(runtime: AppRuntime, userId: number, peerId: number): Promise<UserBlockSettings> {
  const row = await runtime.db.prepare(`SELECT block_private_messages,mute_comments,mute_replies,mute_mentions,mute_likes,mute_friends,hide_posts
    FROM user_block_settings WHERE user_id=? AND blocked_user_id=?`).bind(userId, peerId)
    .first<Record<string, number>>();
  return { blockPrivateMessages: row?.block_private_messages === 1, muteComments: row?.mute_comments === 1,
    muteReplies: row?.mute_replies === 1, muteMentions: row?.mute_mentions === 1,
    muteLikes: row?.mute_likes === 1, muteFriends: row?.mute_friends === 1, hidePosts: row?.hide_posts === 1 };
}

export async function listUserBlocks(runtime: AppRuntime, userId: number) {
  const rows = await runtime.db.prepare(`WITH restrictions AS (
    SELECT r.sender_user_id AS peer_id, json_group_array(r.kind) AS kinds
    FROM user_interaction_restrictions r JOIN users sender ON sender.id=r.sender_user_id
    WHERE r.recipient_user_id=?1 AND sender.status<>'deleted'
    GROUP BY r.sender_user_id
  ), peers AS (
    SELECT blocked_user_id AS peer_id FROM user_block_settings WHERE user_id=?1
    UNION SELECT peer_id FROM restrictions
  )
  SELECT u.id, u.display_name AS displayName, u.avatar_blob_sha256 AS avatarBlobSha256,
    u.status, r.kinds, ${Object.values(columns).map(column => `b.${column}`).join(", ")}
  FROM peers JOIN users u ON u.id=peers.peer_id
  LEFT JOIN user_block_settings b ON b.user_id=?1 AND b.blocked_user_id=u.id
  LEFT JOIN restrictions r ON r.peer_id=u.id
  ORDER BY u.id`).bind(userId)
    .all<{ id: number; displayName: string; avatarBlobSha256: string | null; status: ArchiveUser["status"]; kinds: string | null } & Record<string, unknown>>();
  return rows.results.map(row => ({
    id: row.id,
    displayName: row.status === "deleted" ? translate(runtime.uiLocale, "inbox.actor.deleted") : row.displayName,
    avatarBlobSha256: row.status === "active" ? row.avatarBlobSha256 : null,
    status: row.status,
    interactionRestrictions: row.status === "deleted" ? null : row.kinds === null ? [] : JSON.parse(row.kinds) as RestrictedInteraction[],
    settings: Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, row[column] === 1])) as UserBlockSettings,
  }));
}

// The author expression is supplied by the caller’s static SQL; bind the viewer ID.
export function hiddenPostAuthorSql(author: string) {
  return `EXISTS(SELECT 1 FROM user_block_settings blocks WHERE blocks.user_id=?
    AND blocks.blocked_user_id=${author} AND blocks.hide_posts=1)`;
}

export async function listHiddenPostAuthorIds(runtime: AppRuntime, userId: number): Promise<number[]> {
  const rows = await runtime.db.prepare("SELECT blocked_user_id FROM user_block_settings WHERE user_id=? AND hide_posts=1")
    .bind(userId).all<{ blocked_user_id: number }>();
  return rows.results.map(row => row.blocked_user_id);
}

export async function setUserBlockSettings(runtime: AppRuntime, user: ArchiveUser, peerId: number,
  patch: Partial<UserBlockSettings>, restrictions?: RestrictedInteraction[]): Promise<UserBlockSettings> {
  if (user.id === peerId) throw new HttpError(400, translate(runtime.uiLocale, "block.self"), undefined, "block.self");
  if (!await runtime.db.prepare("SELECT 1 FROM users WHERE id=? AND (?=0 OR status<>'deleted')").bind(peerId, restrictions ? 1 : 0).first())
    throw new HttpError(404, translate(runtime.uiLocale, "timeline.error.userNotFound"), undefined, "timeline.error.userNotFound");
  const entries = (Object.keys(patch) as (keyof UserBlockSettings)[]).map(key => ({ column: columns[key], value: patch[key] ? 1 : 0 }));
  const db = runtime.db;
  const statements = entries.length ? [
    db.prepare(`INSERT INTO user_block_settings(user_id,blocked_user_id,${entries.map(entry => entry.column).join(",")})
      VALUES(?,?,${entries.map(() => "?").join(",")}) ON CONFLICT(user_id,blocked_user_id) DO UPDATE SET
      ${entries.map(entry => `${entry.column}=excluded.${entry.column}`).join(",")}`)
      .bind(user.id, peerId, ...entries.map(entry => entry.value)),
    db.prepare(`INSERT INTO inbox_item_reads(item_id,user_id,read_at)
      SELECT i.id,?,CURRENT_TIMESTAMP FROM inbox_items i WHERE i.recipient_user_id=? AND i.sender_user_id=?
        AND i.suppressed=0 AND ${interactionSuppressedSql("i.recipient_user_id", "i.sender_user_id",
          "CASE WHEN json_extract(i.metadata_json,'$.mention')=1 THEN 'mention' ELSE i.interaction_kind END",
          "json_extract(i.metadata_json,'$.alsoMention')")}
        AND NOT EXISTS(SELECT 1 FROM inbox_item_reads r WHERE r.item_id=i.id AND r.user_id=?)
      ON CONFLICT(item_id,user_id) DO NOTHING`).bind(user.id, user.id, peerId, user.id),
    ...(patch.blockPrivateMessages ? [db.prepare(`UPDATE direct_conversation_states AS s SET last_read_message_id=
      (SELECT MAX(m.id) FROM direct_messages m WHERE m.conversation_id=s.conversation_id AND (m.sender_user_id=s.user_id OR m.delivered=1))
      WHERE s.user_id=? AND s.conversation_id IN (SELECT id FROM direct_conversations
        WHERE lower_user_id=MIN(?,?) AND upper_user_id=MAX(?,?))
        AND EXISTS(SELECT 1 FROM direct_messages m WHERE m.conversation_id=s.conversation_id
          AND (m.sender_user_id=s.user_id OR m.delivered=1) AND m.id>COALESCE(s.last_read_message_id,0))`)
      .bind(user.id, user.id, peerId, user.id, peerId)] : []),
    db.prepare(`DELETE FROM user_block_settings WHERE user_id=? AND blocked_user_id=?
      AND block_private_messages=0 AND mute_comments=0 AND mute_replies=0 AND mute_mentions=0 AND mute_likes=0 AND mute_friends=0 AND hide_posts=0`)
      .bind(user.id, peerId),
  ] : [];
  if (restrictions) statements.push(...interactionRestrictionStatements(db, user, peerId, restrictions));
  await db.batch(statements);
  if (patch.blockPrivateMessages !== undefined) runtime.execution.waitUntil(runtime.env.MESSAGE_ROOM
    .getByName(`${Math.min(user.id, peerId)}:${Math.max(user.id, peerId)}`).changed()
    .catch(error => console.error("Private message notification failed", error)));
  return readUserBlockSettings(runtime, user.id, peerId);
}
