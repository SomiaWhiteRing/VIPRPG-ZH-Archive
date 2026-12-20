import { characterNameSql, workTitleSql } from "./content-names";
import { notificationBatch } from "../push/outbox";
import { mentionNotificationStatements, validateMentions } from "@/app/.server/mentions";
import { interactionSuppressedSql } from "./user-blocks";
import { assertInteractionAllowed, interactionRestrictedSql } from "./interaction-restrictions";
import { timelineStatement } from "@/app/.server/db/timeline";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { workReadCondition } from "@/app/.server/db/work-visibility";
import { commentRecipientReadSql, commentTargetQuery, commentTargetReadCondition } from "@/app/.server/db/comment-visibility";
import { creatorHasListedWorkSql } from "@/app/.server/db/creator-visibility";
import { commentImageGuard, commentImageStatements, commentImagesById, parseCommentImageIds } from "@/app/.server/comments/images";
import { sha256Hex } from "@/lib/sha256";
import type { CommentImage } from "@/lib/comment-images";
import { getD1 } from "@/app/.server/db/d1";
import { auditedEntityBatch, commentAuditSnapshot } from "@/app/.server/db/entity-audit";
import { findUserById } from "@/app/.server/db/users";
import {
  CHARACTER_PORTRAIT_COLUMNS,
  DEFAULT_CHARACTER_PORTRAIT_JOINS,
  PUBLIC_CHARACTER_PORTRAIT_CONDITION,
  mapCharacterPortrait,
  type CharacterPortraitRow,
} from "@/app/.server/db/character-portrait-library";
import type { AppRuntime } from "@/app/.server/runtime";
import {
  bodyEmojis,
  contentEmojiStatements,
  validateBodyEmojis,
} from "@/app/.server/emojis/service";
import { bodyLength, emojiText, FACE_EMOJI_PATTERN } from "@/lib/face-emojis";
import {
  COMMENT_REPLY_PAGE_SIZE,
  COMMENT_REPLY_PREVIEW_SIZE,
} from "@/lib/comment-pagination";
import type { CommentTarget } from "@/lib/comment-target";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import type {
  CommentBodySegment,
  CommentDto,
  CommentPage,
  RootCommentPage,
  CommentReplyPage,
  FaceEmoji,
  UserCommentSummary,
  WorkCollection,
  WorkCommunitySummary,
} from "@/lib/dto/db/work-community";
import { hasPermission } from "@/lib/authz/permissions";
import { HttpError } from "@/lib/http";
import { UiHttpError } from "@/lib/i18n/feedback";
import { recordWorkPlay, viewCounts } from "@/app/.server/views/service";
import { parseFavoriteNote, parseUserTags } from "@/lib/user-tags";

export type { CommentTarget } from "@/lib/comment-target";

const MAX_COMMENT_LENGTH = 2000;
type CommentRow = {
  id: number;
  floor_number?: number | null;
  pinned_at?: string | null;
  work_id: number | null;
  creator_id: number | null;
  character_id: number | null;
  catalog_id: number | null;
  root_comment_id: number | null;
  reply_to_comment_id: number | null;
  reply_to_display_name: string | null;
  user_id: number;
  author_name: string | null;
  author_avatar_blob_sha256: string | null;
  body: string | null;
  status: "published" | "hidden" | "deleted";
  created_at: string;
  updated_at: string;
  edited_at: string | null;
  reply_count?: number;
  like_count?: number;
  liked_by_me?: number;
  root_status?: "published" | "hidden" | "deleted" | null;
};

export async function recordWorkPlayed(
  runtime: AppRuntime,
  workId: number,
  userId: number | null,
): Promise<void> {
  const database = getD1(runtime);
  const access = workReadCondition(await getCurrentUser(runtime));
  const work = await database.prepare(`SELECT
    (SELECT COUNT(*) FROM user_work_entries WHERE work_id=w.id AND last_played_at IS NOT NULL) AS count
    FROM works w WHERE w.id=? AND ${access.sql}`).bind(workId, ...access.binds).first<{ count: number }>();
  if (!work) throw new UiHttpError(404, "comment.error.workMissing");
  const [counter] = await Promise.allSettled([recordWorkPlay(runtime, workId, work.count)]);
  // Personal history must still update when the public counter is unavailable.
  if (userId !== null) {
    // Existing recent history may predate the shared first-play path.
    const [, , result] = await database.batch([
      database.prepare(`INSERT INTO user_work_first_plays(user_id,work_id,first_observed_at)
        SELECT ?,w.id,CASE WHEN EXISTS(SELECT 1 FROM user_work_entries
          WHERE work_id=w.id AND user_id=? AND last_played_at IS NOT NULL) THEN NULL ELSE CURRENT_TIMESTAMP END
        FROM works w WHERE w.id=? AND ${access.sql} AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')
        ON CONFLICT(user_id,work_id) DO NOTHING`).bind(userId, userId, workId, ...access.binds, userId),
      timelineStatement(database, { userId, kind: "play", action: "初次游玩", eventKey: `first-play:${userId}:${workId}`, workId,
        predicate: "changes()=1 AND EXISTS(SELECT 1 FROM public_works WHERE id=?) AND EXISTS(SELECT 1 FROM user_work_first_plays WHERE user_id=? AND work_id=? AND first_observed_at IS NOT NULL)", args: [workId, userId, workId] }),
      database.prepare(
        `INSERT INTO user_work_entries(work_id, user_id, last_played_at, updated_at)
         SELECT w.id,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
         FROM works w WHERE w.id=? AND ${access.sql}
         ON CONFLICT(work_id, user_id) DO UPDATE SET
           last_played_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP RETURNING work_id`,
      )
      .bind(userId, workId, ...access.binds),
    ]);
    if (result.results.length !== 1) throw new UiHttpError(404, "comment.error.workMissing");
  }
  if (counter.status === "rejected") throw counter.reason;
}

export async function setWorkFavorite(
  runtime: AppRuntime,
  workId: number,
  userId: number,
  favorited: boolean,
  tagInput?: unknown,
  noteInput?: unknown,
): Promise<void> {
  if (!favorited) {
    // Removing one's own relationship does not require access to the work.
    const database = getD1(runtime);
    await database.batch([
      database.prepare(`UPDATE user_work_entries
        SET favorited_at=NULL,favorite_note='',updated_at=CURRENT_TIMESTAMP
        WHERE work_id=? AND user_id=?`).bind(workId, userId),
      database.prepare(`DELETE FROM user_work_entries
        WHERE work_id=? AND user_id=? AND last_played_at IS NULL AND favorited_at IS NULL`).bind(workId, userId),
    ]);
    return;
  }
  const tags = tagInput === undefined ? undefined : parseUserTags(tagInput);
  const note = noteInput === undefined ? undefined : parseFavoriteNote(noteInput);
  const database = getD1(runtime);
  const access = workReadCondition(await getCurrentUser(runtime));
  const results = await database.batch([
    timelineStatement(database, { userId, kind: "favorite", action: "收藏了作品", workId,
      predicate: "EXISTS(SELECT 1 FROM public_works WHERE id=?) AND NOT EXISTS(SELECT 1 FROM user_work_entries WHERE work_id=? AND user_id=? AND favorited_at IS NOT NULL)", args: [workId, workId, userId] }),
    database
      .prepare(
        `INSERT INTO user_work_entries(work_id, user_id, favorited_at, favorite_note, updated_at)
         SELECT id,?,CURRENT_TIMESTAMP,?,CURRENT_TIMESTAMP
         FROM works w WHERE w.id=? AND ${access.sql}
         ON CONFLICT(work_id, user_id) DO UPDATE SET
           favorited_at = COALESCE(user_work_entries.favorited_at,excluded.favorited_at),
           favorite_note = CASE WHEN ?=1 THEN excluded.favorite_note ELSE user_work_entries.favorite_note END,
           updated_at = CURRENT_TIMESTAMP`,
      )
      .bind(userId, note ?? "", workId, ...access.binds, note !== undefined ? 1 : 0),
    ...(tags !== undefined ? [
      database.prepare(`DELETE FROM user_work_tags WHERE work_id=? AND user_id=?
        AND EXISTS(SELECT 1 FROM works w WHERE w.id=? AND ${access.sql}) AND name NOT IN (SELECT value FROM json_each(?))`)
        .bind(workId, userId, workId, ...access.binds, JSON.stringify(tags)),
      database.prepare(
        `INSERT INTO user_work_tags(work_id,user_id,name,sort_order)
         SELECT e.work_id,e.user_id,t.value,CAST(t.key AS INTEGER)
         FROM user_work_entries e JOIN json_each(?) t
         WHERE e.work_id=? AND e.user_id=? AND e.favorited_at IS NOT NULL
           AND EXISTS(SELECT 1 FROM works w WHERE w.id=? AND ${access.sql})
         ON CONFLICT(work_id,user_id,name) DO UPDATE SET sort_order=excluded.sort_order
         WHERE user_work_tags.sort_order IS NOT excluded.sort_order`,
      ).bind(JSON.stringify(tags), workId, userId, workId, ...access.binds),
    ] : []),
  ]);
  if ((results[1].meta.changes ?? 0) < 1)
    throw new UiHttpError(404, "comment.error.workMissing");
}

export async function getWorkCommunitySummary(
  runtime: AppRuntime,
  workId: number,
  userId: number | null,
): Promise<WorkCommunitySummary> {
  // The authorized detail query already supplies these numbers in this request.
  const known = runtime.memo.get(`work-stats:${workId}`) as Omit<WorkCommunitySummary, "favoritedByMe"> | undefined;
  if (known) {
    const favorite = userId === null ? null : await getD1(runtime).prepare(
      "SELECT 1 FROM user_work_entries WHERE work_id=? AND user_id=? AND favorited_at IS NOT NULL",
    ).bind(workId, userId).first();
    return { ...known, favoritedByMe: favorite !== null };
  }
  const access = workReadCondition(await getCurrentUser(runtime));
  const row = await getD1(runtime)
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM user_work_entries WHERE work_id = w.id AND last_played_at IS NOT NULL) AS legacy_player_count,
         (SELECT COUNT(*) FROM published_comments c WHERE c.work_id=w.id) AS comment_count,
         (SELECT COUNT(*) FROM user_work_entries e JOIN users u ON u.id=e.user_id
          WHERE e.work_id=w.id AND e.favorited_at IS NOT NULL AND u.status='active') AS favorite_count,
         EXISTS(SELECT 1 FROM user_work_entries ue
          WHERE ue.work_id = w.id AND ue.user_id = ? AND ue.favorited_at IS NOT NULL) AS favorited_by_me
       FROM works w WHERE w.id = ? AND ${access.sql} LIMIT 1`,
    )
    .bind(userId ?? 0, workId, ...access.binds)
    .first<{
      legacy_player_count: number;
      comment_count: number;
      favorite_count: number;
      favorited_by_me: number;
    }>();
  if (!row) throw new UiHttpError(404, "comment.error.workMissing");
  const [views, plays] = await Promise.all([
    viewCounts(runtime, "work", [workId]),
    viewCounts(runtime, "play", [workId], { [workId]: row.legacy_player_count }),
  ]);
  return {
    viewCount: views[workId],
    playerCount: plays[workId],
    commentCount: row.comment_count,
    favoriteCount: row.favorite_count,
    favoritedByMe: row.favorited_by_me === 1,
  };
}

export async function listWorkCollections(runtime: AppRuntime, workId: number, requestedPage: number, notesOnly = false, includeItems = true) {
  const database = getD1(runtime);
  const access = workReadCondition(await getCurrentUser(runtime));
  // Counts can include private collections; named entries and notes cannot.
  const where = `e.work_id=? AND e.favorited_at IS NOT NULL
    ${notesOnly ? "AND trim(e.favorite_note) <> ''" : ""}
    AND u.status='active' AND u.profile_show_favorites=1
    AND EXISTS(SELECT 1 FROM works w WHERE w.id=? AND ${access.sql})`;
  const count = await database.prepare(
    `SELECT COUNT(*) AS total FROM user_work_entries e JOIN users u ON u.id=e.user_id WHERE ${where}`,
  ).bind(workId, workId, ...access.binds).first<{ total: number }>();
  const total = count?.total ?? 0;
  const pageSize = 20;
  const page = Math.min(Math.max(1, requestedPage), Math.max(1, Math.ceil(total / pageSize)));
  if (!includeItems || total === 0) return { items: [], total, page, pageSize };
  const rows = await database.prepare(
    `SELECT u.id AS userId,u.display_name AS displayName,u.avatar_blob_sha256 AS avatarBlobSha256,
            e.favorited_at AS favoritedAt,e.favorite_note AS note
     FROM user_work_entries e JOIN users u ON u.id=e.user_id WHERE ${where}
     ORDER BY e.favorited_at DESC,e.user_id DESC LIMIT ? OFFSET ?`,
  ).bind(workId, workId, ...access.binds, pageSize, (page - 1) * pageSize).all<WorkCollection>();
  return { items: rows.results, total, page, pageSize };
}

export async function canPinWorkComments(
  runtime: AppRuntime,
  workId: number,
  user: ArchiveUser | null,
): Promise<boolean> {
  if (!user) return false;
  if (hasPermission(user, "comment.manage_any")) return true;
  return !!(await getD1(runtime)
    .prepare("SELECT 1 FROM work_uploaders WHERE work_id=? AND user_id=?")
    .bind(workId, user.id)
    .first());
}

export async function pinComment(
  runtime: AppRuntime,
  id: number,
  user: ArchiveUser,
  pinned: unknown,
): Promise<CommentDto> {
  if (typeof pinned !== "boolean") throw new UiHttpError(400, "comment.error.pinState");
  const comment = await readCommentForUser(runtime, id, user.id);
  if (comment.target.kind !== "work" || comment.rootCommentId !== null)
    throw new UiHttpError(400, "comment.error.pinRoot");
  if (!(await canPinWorkComments(runtime, comment.target.id, user)))
    throw new UiHttpError(403, "comment.error.pinPermission");
  const access = commentTargetReadCondition(user);
  const result = await getD1(runtime).prepare(`UPDATE comments SET pinned_at=CASE WHEN ?=1 THEN COALESCE(pinned_at,CURRENT_TIMESTAMP) ELSE NULL END
    WHERE id=? AND id IN (SELECT c.id FROM published_comments c WHERE ${access.sql})
      AND (?=1 OR EXISTS(SELECT 1 FROM work_uploaders WHERE work_id=comments.work_id AND user_id=?))
      AND (?=0 OR NOT EXISTS(SELECT 1 FROM comments other
        WHERE other.work_id=comments.work_id AND other.pinned_at IS NOT NULL AND other.id<>comments.id)) RETURNING id`)
    .bind(pinned ? 1 : 0, id, ...access.binds, hasPermission(user, "comment.manage_any") ? 1 : 0, user.id, pinned ? 1 : 0).all();
  if (result.results.length !== 1) throw new UiHttpError(pinned ? 409 : 404, "comment.error.unavailable");
  return readCommentForUser(runtime, id, user.id);
}

export async function listRootComments(
  runtime: AppRuntime,
  target: CommentTarget,
  currentUserId: number | null,
  cursor: string | null,
  limit = 20,
  requestedPage = 1,
): Promise<RootCommentPage> {
  const parsed = decodeCursor(cursor);
  const size = clampPageSize(limit);
  const targetColumn = `${target.kind}_id`;
  const descending = target.kind === "work" || target.kind === "catalog";
  const direction = descending ? "DESC" : "ASC";
  const comparison = descending ? "<" : ">";
  const user = await getCurrentUser(runtime);
  const access = commentTargetReadCondition(user);
  const clauses = [
    `c.${targetColumn} = ?`,
    "c.root_comment_id IS NULL",
    "c.status IN ('published','deleted')",
    "u.status IN ('active','deleted')",
    access.sql,
  ];
  const binds: Array<string | number> = [target.id, ...access.binds];
  const database = getD1(runtime);
  const count = await database.prepare(`SELECT COUNT(*) AS total FROM comments c JOIN users u ON u.id=c.user_id
    WHERE ${clauses.join(" AND ")} AND (c.pinned_at IS NULL OR c.status='deleted')`)
    .bind(...binds).first<{ total: number }>();
  const total = count?.total ?? 0;
  const pageNumber = Math.min(requestedPage, Math.max(1, Math.ceil(total / size)));
  if (parsed) {
    clauses.push(`(c.created_at ${comparison} ? OR (c.created_at = ? AND c.id ${comparison} ?))`);
    binds.push(parsed.createdAt, parsed.createdAt, parsed.id);
  }
  // Pins are an extra first-page group; only ordinary roots advance the cursor.
  const rootStatement = (pinned: boolean) =>
    database
      .prepare(
        `SELECT c.id,c.pinned_at,c.work_id,c.creator_id,c.character_id,c.catalog_id,c.root_comment_id,c.reply_to_comment_id,
          ${commentFloorSql(target.kind)} AS floor_number,
          NULL AS reply_to_display_name,c.user_id,u.display_name AS author_name,u.avatar_blob_sha256 AS author_avatar_blob_sha256,c.body,c.status,
          c.created_at,c.updated_at,c.edited_at,
          (SELECT COUNT(*) FROM comments r LEFT JOIN users ru ON ru.id=r.user_id
           WHERE r.root_comment_id=c.id AND ${visibleReplySql("r", "ru")}) AS reply_count,
          (SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id=c.id) AS like_count,
          ${currentUserId ? "EXISTS(SELECT 1 FROM comment_likes ml WHERE ml.comment_id=c.id AND ml.user_id=?)" : "0"} AS liked_by_me
       FROM comments c JOIN users u ON u.id=c.user_id
       WHERE ${[...clauses, pinned ? "(c.pinned_at IS NOT NULL AND c.status='published')" : "(c.pinned_at IS NULL OR c.status='deleted')"].join(" AND ")}
       ORDER BY ${pinned ? "c.pinned_at DESC," : ""} c.created_at ${direction},c.id ${direction} LIMIT ? OFFSET ?`,
      )
      .bind(
        ...(currentUserId
          ? [currentUserId, ...binds, pinned ? -1 : size + 1]
          : [...binds, pinned ? -1 : size + 1]),
        pinned || parsed ? 0 : (pageNumber - 1) * size,
      );
  const knownPublic = runtime.memo.get(`public-target:${target.kind}:${target.id}`) === true;
  const targetQuery = commentTargetQuery(target, user);
  const results = await database.batch([
    ...(!knownPublic ? [database.prepare(targetQuery.sql).bind(...targetQuery.binds)] : []),
    rootStatement(false),
  ]);
  const rowsResult = results[results.length - 1];
  if (!knownPublic && !results[0].results?.length)
    throw new UiHttpError(404, `comment.error.${target.kind}Missing`);
  const page = await pageFromRows(
    runtime,
    (rowsResult.results ?? []) as CommentRow[],
    size,
    currentUserId,
  );
  if (!parsed && pageNumber === 1 && target.kind === "work") {
    const pinnedRows = (await rootStatement(true).all<CommentRow>()).results;
    const emojis = await emojiMap(runtime, pinnedRows);
    const images = await commentImagesById(database, pinnedRows.map((row) => row.id));
    page.items.unshift(...pinnedRows.map((row) => mapComment(row, currentUserId, emojis, images)));
  }
  const rootsWithReplies = page.items.filter((comment) => comment.replyCount);
  if (rootsWithReplies.length) {
    const previews = await database.batch(
      rootsWithReplies.map((comment) =>
        replyRowsStatement(
          database,
          comment.id,
          currentUserId,
          user,
          COMMENT_REPLY_PREVIEW_SIZE,
        ),
      ),
    );
    const emojis = await emojiMap(
      runtime,
      previews.flatMap((result) => result.results as CommentRow[]),
    );
    const images = await commentImagesById(database, previews.flatMap((result) => (result.results as CommentRow[]).map((row) => row.id)));
    rootsWithReplies.forEach((comment, index) => {
      comment.replyPreview = (previews[index].results as CommentRow[]).map(
        (row) => mapComment(row, currentUserId, emojis, images),
      );
    });
  }
  return { ...page, total, page: pageNumber, pageSize: size };
}

export async function listReplies(
  runtime: AppRuntime,
  rootCommentId: number,
  currentUserId: number | null,
  requestedPage = 1,
  commentId?: number,
): Promise<CommentReplyPage> {
  const database = getD1(runtime);
  const user = await getCurrentUser(runtime);
  const access = commentTargetReadCondition(user);
  const [rootResult, countResult, positionResult] = await database.batch([
    database
      .prepare(
        `SELECT c.id
         FROM comments c JOIN users u ON u.id=c.user_id
         WHERE c.id=? AND c.root_comment_id IS NULL
           AND c.status IN ('published','deleted') AND u.status IN ('active','deleted')
           AND ${access.sql}
         LIMIT 1`,
      )
      .bind(rootCommentId, ...access.binds),
    database
      .prepare(
        `SELECT COUNT(*) AS total FROM comments c LEFT JOIN users u ON u.id=c.user_id
         WHERE c.root_comment_id=? AND ${visibleReplySql("c", "u")}`,
      )
      .bind(rootCommentId),
    database
      .prepare(
        `SELECT COUNT(*) AS position FROM comments c LEFT JOIN users u ON u.id=c.user_id
         JOIN comments selected ON selected.id=? AND selected.root_comment_id=c.root_comment_id
         WHERE c.root_comment_id=? AND ${visibleReplySql("c", "u")}
           AND (c.created_at < selected.created_at OR (c.created_at=selected.created_at AND c.id <= selected.id))`,
      )
      .bind(commentId ?? 0, rootCommentId),
  ]);
  if (!rootResult.results?.length) throw new UiHttpError(404, "comment.error.threadMissing");
  const total = (countResult.results as { total: number }[])[0]?.total ?? 0;
  const position =
    (positionResult.results as { position: number }[])[0]?.position ?? 0;
  const desiredPage =
    position > 0
      ? Math.ceil(position / COMMENT_REPLY_PAGE_SIZE)
      : Number.isSafeInteger(requestedPage) && requestedPage > 0
        ? requestedPage
        : 1;
  const page = Math.min(
    desiredPage,
    Math.max(1, Math.ceil(total / COMMENT_REPLY_PAGE_SIZE)),
  );
  const statements = [
    replyRowsStatement(
      database,
      rootCommentId,
      currentUserId,
      user,
      COMMENT_REPLY_PAGE_SIZE,
      (page - 1) * COMMENT_REPLY_PAGE_SIZE,
    ),
  ];
  if (page > 1)
    statements.push(
      replyRowsStatement(
        database,
        rootCommentId,
        currentUserId,
        user,
        COMMENT_REPLY_PREVIEW_SIZE,
      ),
    );
  const results = await database.batch(statements);
  const emojis = await emojiMap(
    runtime,
    results.flatMap((result) => result.results as CommentRow[]),
  );
  const images = await commentImagesById(database, results.flatMap((result) => (result.results as CommentRow[]).map((row) => row.id)));
  const items = (results[0].results as CommentRow[]).map((row) =>
    mapComment(row, currentUserId, emojis, images),
  );
  const preview =
    page === 1
      ? items.slice(0, COMMENT_REPLY_PREVIEW_SIZE)
      : (results[1].results as CommentRow[]).map((row) =>
          mapComment(row, currentUserId, emojis, images),
        );
  return { items, preview, total, page, pageSize: COMMENT_REPLY_PAGE_SIZE };
}

function visibleReplySql(comment: string, user: string): string {
  return `${comment}.status IN ('published','deleted') AND ${user}.status IN ('active','deleted')`;
}

function replyRowsStatement(
  database: D1Database,
  rootCommentId: number,
  currentUserId: number | null,
  user: ArchiveUser | null,
  limit: number,
  offset = 0,
): D1PreparedStatement {
  const access = commentTargetReadCondition(user);
  return database
    .prepare(
      `SELECT c.id,c.pinned_at,c.work_id,c.creator_id,c.character_id,c.catalog_id,c.root_comment_id,c.reply_to_comment_id,
          (SELECT target.display_name FROM published_comments target_comment
           JOIN users target ON target.id=target_comment.user_id
           WHERE target_comment.id=c.reply_to_comment_id) AS reply_to_display_name,
          root.status AS root_status,c.user_id,u.display_name AS author_name,u.avatar_blob_sha256 AS author_avatar_blob_sha256,c.body,c.status,
          c.created_at,c.updated_at,c.edited_at,
          0 AS reply_count,
          (SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id=c.id) AS like_count,
          ${currentUserId ? "EXISTS(SELECT 1 FROM comment_likes ml WHERE ml.comment_id=c.id AND ml.user_id=?)" : "0"} AS liked_by_me
       FROM comments c
       LEFT JOIN users u ON u.id=c.user_id AND u.status IN ('active','deleted')
       JOIN comments root ON root.id=c.root_comment_id
       JOIN users root_user ON root_user.id=root.user_id
       WHERE c.root_comment_id=? AND ${visibleReplySql("c", "u")}
         AND root.status IN ('published','deleted') AND root_user.status IN ('active','deleted')
         AND ${access.sql}
       ORDER BY c.created_at ASC,c.id ASC LIMIT ? OFFSET ?`,
    )
    .bind(
      ...(currentUserId
        ? [currentUserId, rootCommentId, ...access.binds, limit, offset]
        : [rootCommentId, ...access.binds, limit, offset]),
    );
}

type UserCommentsSearch = {
  userId: number;
  publicOnly?: boolean;
  kind?: CommentTarget["kind"];
  page?: number;
  pageSize?: number;
};

export function searchUserComments(runtime: AppRuntime, input: UserCommentsSearch, mode: "preview"): Promise<UserCommentSummary[]>;
export function searchUserComments(runtime: AppRuntime, input: UserCommentsSearch): Promise<{
  items: UserCommentSummary[];
  total: number;
  page: number;
  pageSize: number;
}>;
export async function searchUserComments(runtime: AppRuntime, input: UserCommentsSearch, mode?: "preview") {
  const pageSize = Math.max(1, Math.min(100, Math.floor(input.pageSize ?? 20)));
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const access = commentTargetReadCondition(await getCurrentUser(runtime));
  // Push the author predicate into the public view instead of enumerating every
  // visible comment. The view retains author, root and target visibility rules.
  const base = input.publicOnly ? "FROM public_comments c" : "FROM comments c JOIN users u ON u.id=c.user_id";
  const where = (input.publicOnly ? `WHERE c.user_id=? AND (c.creator_id IS NULL OR ${creatorHasListedWorkSql("c.creator_id")})`
    : `WHERE c.user_id=? AND c.status<>'deleted' AND ${access.sql}`)
    + (input.kind ? ` AND c.${input.kind}_id IS NOT NULL` : "");
  const binds = [input.userId, ...(input.publicOnly ? [] : access.binds)];
  const from = `${base} LEFT JOIN works w ON w.id=c.work_id LEFT JOIN creators cr ON cr.id=c.creator_id LEFT JOIN characters ch ON ch.id=c.character_id LEFT JOIN catalogs catalog ON catalog.id=c.catalog_id
    ${DEFAULT_CHARACTER_PORTRAIT_JOINS} AND ${PUBLIC_CHARACTER_PORTRAIT_CONDITION} ${where}`;
  const database = getD1(runtime);
  if (!mode && input.publicOnly && !await database.prepare(`SELECT 1 ${base} ${where} LIMIT 1`).bind(...binds).first())
    return { items: [], total: 0, page, pageSize };
  const rowsQuery = database
    .prepare(
      `SELECT c.id,c.work_id,c.creator_id,c.character_id,c.catalog_id,CASE WHEN c.work_id IS NOT NULL THEN ${workTitleSql(runtime.uiLocale)} WHEN c.creator_id IS NOT NULL THEN cr.name WHEN c.catalog_id IS NOT NULL THEN catalog.title ELSE ${characterNameSql(runtime.uiLocale)} END AS target_title,
      COALESCE(catalog.cover_blob_sha256,(SELECT ma.blob_sha256 FROM work_media_assets wma JOIN media_assets ma ON ma.id=wma.media_asset_id WHERE wma.work_id=COALESCE(w.id,
        (SELECT ci.work_id FROM catalog_items ci JOIN public_works cw ON cw.id=ci.work_id WHERE ci.catalog_id=c.catalog_id ORDER BY ci.sort_order,ci.work_id DESC LIMIT 1))
        AND wma.role='cover' ORDER BY wma.sort_order LIMIT 1)) AS cover_blob_sha256,
      cr.avatar_blob_sha256,${CHARACTER_PORTRAIT_COLUMNS},
      COALESCE(c.body,'') AS body,(SELECT COUNT(*) FROM comment_images ci WHERE ci.comment_id=c.id AND ci.status='ready') AS image_count,c.status,c.updated_at,c.edited_at,(SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id=c.id) AS like_count ${from} ORDER BY c.updated_at DESC,c.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, pageSize, (page - 1) * pageSize);
  const [rowsResult, countResult] = mode === "preview" ? [await rowsQuery.all()] : await database.batch([
    rowsQuery,
    database.prepare(`SELECT COUNT(*) AS count ${base} ${where}`).bind(...binds),
  ]);
  const rows = (rowsResult.results ?? []) as Array<{
    id: number;
    work_id: number | null;
    creator_id: number | null;
    character_id: number | null;
    catalog_id: number | null;
    target_title: string;
    image_count: number;
    cover_blob_sha256: string | null;
    avatar_blob_sha256: string | null;
    body: string;
    status: "published" | "hidden" | "deleted";
    updated_at: string;
    edited_at: string | null;
    like_count: number;
  } & CharacterPortraitRow>;
  const items = rows.map((row) => ({
    id: row.id,
    target: commentTarget(row),
    targetTitle: row.target_title,
    coverBlobSha256: row.cover_blob_sha256,
    avatarBlobSha256: row.avatar_blob_sha256,
    portrait: mapCharacterPortrait(row),
    body: emojiText(row.body, runtime.uiLocale),
    imageCount: row.image_count,
    status: row.status,
    likeCount: row.like_count,
    updatedAt: row.updated_at,
    editedAt: row.edited_at,
  }));
  if (!countResult) return items;
  return {
    items,
    total: Number(
      (countResult.results?.[0] as { count?: number } | undefined)?.count ?? 0,
    ),
    page,
    pageSize,
  };
}

export async function createComment(
  runtime: AppRuntime,
  target: CommentTarget,
  userId: number,
  bodyInput: unknown,
  replyToCommentId?: number,
  imagesInput?: unknown,
  requestKeyInput?: unknown,
): Promise<CommentDto> {
  await assertReadableCommentTarget(runtime, target);
  const targetQuery = commentTargetQuery(target, await getCurrentUser(runtime));
  const body = normalizeCommentBody(bodyInput);
  let rootCommentId: number | null = null;
  let replyToId: number | null = null;
  let replyRecipientId: number | null = null;
  if (replyToCommentId !== undefined) {
    const replyTarget = await getD1(runtime)
      .prepare(
        `SELECT c.id,c.user_id,c.work_id,c.creator_id,c.character_id,c.catalog_id,c.root_comment_id,c.status,
        COALESCE(root.status,c.status) AS root_status
        FROM comments c LEFT JOIN comments root ON root.id=c.root_comment_id
        JOIN users author ON author.id=c.user_id
        JOIN users root_author ON root_author.id=COALESCE(root.user_id,c.user_id)
        WHERE c.id=? AND author.status IN ('active','deleted')
          AND root_author.status IN ('active','deleted') LIMIT 1`,
      )
      .bind(replyToCommentId)
      .first<{
        id: number;
        user_id: number;
        work_id: number | null;
        creator_id: number | null;
        character_id: number | null;
        catalog_id: number | null;
        root_comment_id: number | null;
        status: string;
        root_status: string;
      }>();
    if (
      !replyTarget ||
      !targetMatchesRow(target, replyTarget) ||
      replyTarget.status !== "published" ||
      replyTarget.root_status !== "published"
    )
      throw new UiHttpError(409, "comment.error.replyUnavailable");
    rootCommentId = replyTarget.root_comment_id ?? replyTarget.id;
    replyToId = replyTarget.root_comment_id === null ? null : replyTarget.id;
    replyRecipientId = replyTarget.user_id;
  }
  const db = getD1(runtime);
  const ids = parseCommentImageIds(imagesInput);
  const requestKey = requestKeyInput ?? crypto.randomUUID();
  if (typeof requestKey !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(requestKey))
    throw new UiHttpError(400, "comment.error.invalidSubmissionId");
  const requestHash = await sha256Hex(new TextEncoder().encode(JSON.stringify({ target, body, replyToCommentId, ids })).buffer);
  const previousRequest = async () => {
    const previous = await db.prepare("SELECT id,request_hash FROM comments WHERE user_id=? AND request_key=?")
      .bind(userId, requestKey).first<{ id: number; request_hash: string }>();
    if (previous && previous.request_hash !== requestHash) throw new UiHttpError(409, "comment.error.submissionChanged");
    return previous;
  };
  const previous = await previousRequest();
  if (previous) return readCommentForUser(runtime, previous.id, userId);
  if (replyRecipientId !== null) await assertInteractionAllowed(db, replyRecipientId, userId, "reply");
  await validateBodyEmojis(db, body);
  await validateMentions(db, userId, body);
  const guard = commentImageGuard(ids, userId);
  const source = "SELECT id FROM comments WHERE user_id=? AND request_key=?";
  try {
    const results = await notificationBatch(runtime, [
      db.prepare(`INSERT INTO comments(work_id,creator_id,character_id,catalog_id,user_id,root_comment_id,reply_to_comment_id,body,status,request_key,request_hash)
        VALUES(?,?,?,?,?,?,?,CASE WHEN ${guard.sql} AND EXISTS(${targetQuery.sql}) THEN ? ELSE NULL END,'published',?,?) RETURNING id`)
        .bind(target.kind === "work" ? target.id : null, target.kind === "creator" ? target.id : null,
          target.kind === "character" ? target.id : null, target.kind === "catalog" ? target.id : null, userId, rootCommentId, replyToId,
          ...guard.args, ...targetQuery.binds, body, requestKey, requestHash),
      ...contentEmojiStatements(db, "comment", source, [userId, requestKey], body, userId, true),
      ...commentImageStatements(db, ids, userId, source, [userId, requestKey]),
      // Same transaction as publication; retries return the existing comment above.
      db.prepare(`INSERT INTO inbox_items(type,sender_user_id,recipient_user_id,title,body,event_key,work_comment_id,interaction_kind,suppressed)
        SELECT 'system_notice',c.user_id,recipient.id,'','',
          'work-comment:'||c.id||':'||recipient.id,c.id,'comment',${interactionSuppressedSql("recipient.id", "c.user_id", "'comment'")}
        FROM published_comments c
        JOIN users recipient ON recipient.id IN (
          SELECT user_id FROM work_uploaders WHERE work_id=c.work_id
        )
        WHERE c.user_id=? AND c.request_key=? AND c.work_id IS NOT NULL
          AND c.root_comment_id IS NULL
          AND recipient.id<>c.user_id AND recipient.status='active'
          AND recipient.notify_uploaded_work_comments=1
          AND ${commentRecipientReadSql("c", "recipient.id")}
        ON CONFLICT(event_key) DO NOTHING`).bind(userId, requestKey),
      db.prepare(`INSERT INTO inbox_items(type,sender_user_id,recipient_user_id,title,body,event_key,reply_comment_id,interaction_kind,suppressed)
        SELECT 'system_notice',c.user_id,recipient.id,'','',
          'comment-reply:'||c.id||':'||recipient.id,c.id,'reply',${interactionSuppressedSql("recipient.id", "c.user_id", "'reply'")}
        FROM published_comments c
        JOIN published_comments target ON target.id=COALESCE(c.reply_to_comment_id,c.root_comment_id)
        JOIN users recipient ON recipient.id=target.user_id
        WHERE c.user_id=? AND c.request_key=? AND c.root_comment_id IS NOT NULL
          AND recipient.id<>c.user_id AND recipient.status='active'
          AND ${commentRecipientReadSql("c", "recipient.id")}
        ON CONFLICT(event_key) DO NOTHING`).bind(userId, requestKey),
      // Catalog owners receive new root comments; replies use the shared reply notice.
      db.prepare(`INSERT INTO inbox_items(type,sender_user_id,recipient_user_id,title,body,event_key,work_comment_id,interaction_kind,suppressed)
        SELECT 'system_notice',c.user_id,recipient.id,'','',
          'catalog-comment:'||c.id||':'||recipient.id,c.id,'comment',${interactionSuppressedSql("recipient.id", "c.user_id", "'comment'")}
        FROM published_comments c JOIN catalogs catalog ON catalog.id=c.catalog_id
        JOIN users recipient ON recipient.id=catalog.owner_user_id
        WHERE c.user_id=? AND c.request_key=? AND c.root_comment_id IS NULL
          AND recipient.id<>c.user_id AND recipient.status='active'
        ON CONFLICT(event_key) DO NOTHING`).bind(userId, requestKey),
      ...mentionNotificationStatements(db, userId, body, "", "comment", source, [userId, requestKey]),
    ]);
    const id = Number((results[0].results[0] as { id: number }).id);
    return readCommentForUser(runtime, id, userId);
  } catch (error) {
    const committed = await previousRequest();
    if (committed) return readCommentForUser(runtime, committed.id, userId);
    const valid = await db.prepare(`SELECT 1 AS ok WHERE ${guard.sql}`).bind(...guard.args).first();
    if (!valid) throw new UiHttpError(409, "comment.error.imageUsedRetry");
    await assertReadableCommentTarget(runtime, target);
    if (rootCommentId !== null && !(await db.prepare(`SELECT id FROM published_comments
      WHERE id=? AND (? IS NULL OR EXISTS(SELECT 1 FROM published_comments target WHERE target.id=?))`)
      .bind(rootCommentId, replyToId, replyToId).first()))
      throw new UiHttpError(409, "comment.error.replyUnavailable");
    throw error;
  }
}

async function commentActor(runtime: AppRuntime, userId: number) {
  const currentUser = await getCurrentUser(runtime);
  const actor = currentUser?.id === userId ? currentUser : await findUserById(runtime, userId);
  if (!actor || actor.status !== "active") throw new UiHttpError(403, "comment.error.accountUnavailable");
  return actor;
}

export async function updateComment(
  runtime: AppRuntime,
  id: number,
  userId: number,
  bodyInput: unknown,
  imagesInput?: unknown,
): Promise<CommentDto> {
  const body = normalizeCommentBody(bodyInput);
  const db = getD1(runtime);
  const actor = await commentActor(runtime, userId);
  const access = commentTargetReadCondition(actor, "comments");
  const previous = await db
    .prepare(
      `SELECT body FROM comments WHERE id=? AND user_id=? AND status IN('published','hidden') AND ${access.sql}`,
    )
    .bind(id, userId, ...access.binds)
    .first<{ body: string }>();
  if (!previous) throw new UiHttpError(404, "comment.error.editUnavailable");
  await validateBodyEmojis(db, body, previous.body);
  await validateMentions(db, userId, body, previous.body);
  const source =
    `SELECT id FROM comments WHERE id=? AND user_id=? AND status IN('published','hidden') AND ${access.sql}`;
  const sourceBinds = [id, userId, ...access.binds];
  const ids = imagesInput === undefined ? undefined : parseCommentImageIds(imagesInput);
  const guard = ids === undefined ? { sql: "1", args: [] } : commentImageGuard(ids, userId, id);
  if (!(await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.args).first()))
    throw new UiHttpError(409, "comment.error.imageUsed");
  const results = await auditedEntityBatch(db, [
    db
      .prepare(
        `UPDATE comments SET body=CASE WHEN ${guard.sql} THEN ? ELSE NULL END,updated_at=CURRENT_TIMESTAMP,edited_at=CURRENT_TIMESTAMP
      WHERE id=? AND user_id=? AND status IN('published','hidden') AND ${access.sql} RETURNING id`,
      )
      .bind(...guard.args, body, ...sourceBinds),
    ...mentionNotificationStatements(db, userId, body, previous.body, "comment", source, sourceBinds),
    ...contentEmojiStatements(
      db,
      "comment",
      source,
      sourceBinds,
      body,
      userId,
      false,
    ),
    ...(ids === undefined ? [] : commentImageStatements(db, ids, userId, source, sourceBinds)),
  ], { notifications: runtime, actor, eventType: "comment_edit", targets: [{ type: "comment", id }], snapshot: commentAuditSnapshot(id),
    permission: null, authorizationBasis: "content_author", source: "owned", operation: "edit" });
  if (results[0].results.length !== 1)
    throw new UiHttpError(404, "comment.error.editUnavailable");
  return readCommentForUser(runtime, id, userId);
}

export async function deleteComment(
  runtime: AppRuntime,
  id: number,
  userId: number,
): Promise<void> {
  const db = getD1(runtime);
  const actor = await commentActor(runtime, userId);
  const results = await auditedEntityBatch(db, [
    db
      .prepare(
        `UPDATE comments SET body=NULL,status='deleted',pinned_at=NULL,deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND user_id=? AND status<>'deleted' RETURNING id`,
      )
      .bind(id, userId),
    ...contentEmojiStatements(
      db,
      "comment",
      "SELECT id FROM comments WHERE id=? AND user_id=? AND status='deleted'",
      [id, userId],
      "",
      userId,
      false,
    ),
  ], { actor, eventType: "comment_delete", targets: [{ type: "comment", id }], snapshot: commentAuditSnapshot(id),
    permission: null, authorizationBasis: "content_author", source: "owned", operation: "delete" });
  const result = results[0];
  if (result.results.length !== 1)
    throw new UiHttpError(404, "comment.error.deleteUnavailable");
}

export async function moderateComment(
  runtime: AppRuntime,
  id: number,
  actor: ArchiveUser,
  status: "published" | "hidden",
): Promise<CommentDto> {
  const access = commentTargetReadCondition(actor, "comments");
  const current = await getD1(runtime)
    .prepare(`SELECT id,user_id,status FROM comments WHERE id=? AND ${access.sql} LIMIT 1`)
    .bind(id, ...access.binds)
    .first<{ id: number; user_id: number; status: string }>();
  if (!current || current.status === "deleted")
    throw new UiHttpError(404, "comment.error.restoreUnavailable");
  const database = getD1(runtime);
  await auditedEntityBatch(database, [
    database
      .prepare(
        `UPDATE comments SET status=?,pinned_at=CASE WHEN ?='hidden' THEN NULL ELSE pinned_at END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('published','hidden') AND ${access.sql}`,
      )
      .bind(status, status, id, ...access.binds),
  ], { actor, eventType: "comment_moderation", targets: [{ type: "comment", id }], snapshot: commentAuditSnapshot(id),
    permission: "comment.manage_any", source: "admin", operation: status === "hidden" ? "hide" : "restore",
    context: { commentId: id, from: current.status, to: status } });
  return readCommentForUser(runtime, id, actor.id);
}

export async function likeComment(
  runtime: AppRuntime,
  id: number,
  userId: number,
): Promise<void> {
  const access = commentTargetReadCondition(await getCurrentUser(runtime));
  const db = getD1(runtime);
  const target = await db.prepare(`SELECT
      (${interactionRestrictedSql("c.user_id", "?", "like")} AND NOT EXISTS(
        SELECT 1 FROM comment_likes WHERE comment_id=c.id AND user_id=?)) AS restricted
      FROM published_comments c WHERE c.id=? AND ${access.sql}`)
    .bind(userId, userId, id, ...access.binds).first<{ restricted: number }>();
  if (!target) throw new UiHttpError(404, "comment.error.missing");
  if (target.restricted) throw new HttpError(403, "Permission denied", undefined, "core.request.forbidden");
  await notificationBatch(runtime, [
    db.prepare(`INSERT OR IGNORE INTO comment_likes(comment_id,user_id)
      SELECT c.id,? FROM published_comments c WHERE c.id=? AND ${access.sql}
        AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')`)
      .bind(userId, id, ...access.binds, userId),
    db.prepare(`INSERT INTO inbox_items(type,sender_user_id,recipient_user_id,title,body,event_key,like_comment_id,interaction_kind,suppressed)
      SELECT 'system_notice',?,c.user_id,'','','comment-like:'||?||':'||c.id||':'||c.user_id,c.id,
        'like',${interactionSuppressedSql("c.user_id", String(userId), "'like'")}
      FROM published_comments c JOIN users recipient ON recipient.id=c.user_id AND recipient.status='active'
      WHERE c.id=? AND c.user_id<>? AND changes()=1 AND ${commentRecipientReadSql("c", "recipient.id")}
      ON CONFLICT(event_key) DO NOTHING`).bind(userId, userId, id, userId),
  ]);
}

export async function unlikeComment(
  runtime: AppRuntime,
  id: number,
  userId: number,
): Promise<void> {
  await getD1(runtime)
    .prepare(`DELETE FROM comment_likes WHERE comment_id=? AND user_id=?`)
    .bind(id, userId)
    .run();
}

export async function readCommentForUser(
  runtime: AppRuntime,
  id: number,
  viewerId: number | null,
): Promise<CommentDto> {
  const access = commentTargetReadCondition(await getCurrentUser(runtime));
  const row = await getD1(runtime)
    .prepare(
      `SELECT c.id,c.pinned_at,c.work_id,c.creator_id,c.character_id,c.catalog_id,c.root_comment_id,c.reply_to_comment_id,
          ${commentFloorSql()} AS floor_number,
          (SELECT target.display_name FROM published_comments target_comment
           JOIN users target ON target.id=target_comment.user_id
           WHERE target_comment.id=c.reply_to_comment_id) AS reply_to_display_name,
          COALESCE(root.status,c.status) AS root_status,c.user_id,u.display_name AS author_name,u.avatar_blob_sha256 AS author_avatar_blob_sha256,c.body,c.status,
          c.created_at,c.updated_at,c.edited_at,
          (SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id=c.id) AS like_count,
          ${viewerId ? "EXISTS(SELECT 1 FROM comment_likes ml WHERE ml.comment_id=c.id AND ml.user_id=?)" : "0"} AS liked_by_me
       FROM comments c
       LEFT JOIN users u ON u.id=c.user_id
       LEFT JOIN comments root ON root.id=c.root_comment_id
       WHERE c.id=? AND ${access.sql} LIMIT 1`,
    )
    .bind(...(viewerId ? [viewerId, id] : [id]), ...access.binds)
    .first<CommentRow>();
  if (!row) throw new UiHttpError(404, "comment.error.missing");
  return mapComment(row, viewerId, await emojiMap(runtime, [row]), await commentImagesById(getD1(runtime), [row.id]));
}

export async function assertReadableCommentTarget(
  runtime: AppRuntime,
  target: CommentTarget,
): Promise<void> {
  const query = commentTargetQuery(target, await getCurrentUser(runtime));
  const row = await getD1(runtime).prepare(query.sql).bind(...query.binds).first<{
    id: number;
  }>();
  if (!row)
    throw new UiHttpError(404, `comment.error.${target.kind}Missing`);
}

function targetMatchesRow(
  target: CommentTarget,
  row: Pick<CommentRow, "work_id" | "creator_id" | "character_id" | "catalog_id">,
): boolean {
  const actual = commentTarget(row);
  return actual.kind === target.kind && actual.id === target.id;
}

function commentTarget(
  row: Pick<CommentRow, "work_id" | "creator_id" | "character_id" | "catalog_id">,
): CommentTarget {
  if (row.work_id !== null) return { kind: "work", id: row.work_id };
  if (row.creator_id !== null) return { kind: "creator", id: row.creator_id };
  if (row.character_id !== null) return { kind: "character", id: row.character_id };
  if (row.catalog_id !== null) return { kind: "catalog", id: row.catalog_id };
  throw new Error("评论目标不合法");
}

async function emojiMap(
  runtime: AppRuntime,
  rows: CommentRow[],
): Promise<Map<number, FaceEmoji>> {
  return new Map(
    (
      await bodyEmojis(
        getD1(runtime),
        rows.map((row) => row.body),
      )
    ).map((emoji) => [emoji.id, emoji]),
  );
}

// Number all roots, including hidden/deleted ones, so moderation never renumbers a floor.
function commentFloorSql(kind?: CommentTarget["kind"]): string {
  const count = (target: CommentTarget["kind"]) => `(
    SELECT COUNT(*) FROM comments floor
    WHERE floor.root_comment_id IS NULL
      AND floor.${target}_id=c.${target}_id
      AND (floor.created_at,floor.id)<=(c.created_at,c.id)
  )`;
  // A known target avoids an OR across unrelated indexes. Single-comment
  // lookups choose the same indexed count using the row's one non-null target.
  return `CASE WHEN c.root_comment_id IS NOT NULL THEN NULL ELSE ${kind
    ? count(kind)
    : `CASE WHEN c.work_id IS NOT NULL THEN ${count("work")}
        WHEN c.creator_id IS NOT NULL THEN ${count("creator")}
        WHEN c.character_id IS NOT NULL THEN ${count("character")}
        ELSE ${count("catalog")} END`} END`;
}

function mapComment(
  row: CommentRow,
  viewerId: number | null,
  emojis: Map<number, FaceEmoji>,
  images: Map<number, CommentImage[]>,
): CommentDto {
  const deleted = row.status === "deleted";
  return {
    id: row.id,
    floorNumber: row.floor_number ?? null,
    pinned: !deleted && !!row.pinned_at,
    target: commentTarget(row),
    rootCommentId: row.root_comment_id,
    replyTo: !deleted && row.reply_to_comment_id
      ? {
          commentId: row.reply_to_comment_id,
          displayName: row.reply_to_display_name,
        }
      : null,
    author: !deleted && row.author_name
      ? {
          id: row.user_id,
          displayName: row.author_name,
          avatarBlobSha256: row.author_avatar_blob_sha256,
        }
      : null,
    images: deleted ? [] : images.get(row.id) ?? [],
    body: deleted
      ? [{ type: "text", text: row.root_comment_id ? "该回复已删除。" : "该评论已删除。" }]
      : tokenizeBody(row.body ?? "", emojis),
    ...(!deleted && viewerId !== null && row.user_id === viewerId
      ? { bodySource: row.body }
      : {}),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    editedAt: deleted ? null : row.edited_at,
    likeCount: deleted ? 0 : row.like_count ?? 0,
    likedByMe: !deleted && row.liked_by_me === 1,
    ...(row.reply_count === undefined ? {} : { replyCount: row.reply_count }),
    ...(row.root_status && row.root_status !== "published"
      ? { rootDeleted: row.root_status === "deleted" }
      : {}),
  };
}

function tokenizeBody(
  value: string,
  emojis: Map<number, FaceEmoji>,
): CommentBodySegment[] {
  const result: CommentBodySegment[] = [];
  let cursor = 0;
  for (const match of value.matchAll(FACE_EMOJI_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor)
      result.push({ type: "text", text: value.slice(cursor, index) });
    result.push({ type: "emoji", emoji: emojis.get(Number(match[1])) ?? null });
    cursor = index + match[0].length;
  }
  if (cursor < value.length)
    result.push({ type: "text", text: value.slice(cursor) });
  return result.length ? result : [{ type: "text", text: "" }];
}

function normalizeCommentBody(value: unknown): string {
  if (typeof value !== "string") throw new UiHttpError(400, "comment.error.bodyType");
  const body = value.replace(/\r\n?/g, "\n").trim();
  if (!body) throw new UiHttpError(400, "comment.error.bodyEmpty");
  if (bodyLength(body) > MAX_COMMENT_LENGTH)
    throw new UiHttpError(400, "comment.error.bodyLength");
  return body;
}

async function pageFromRows(
  runtime: AppRuntime,
  rows: CommentRow[],
  size: number,
  viewerId: number | null,
  cursorField: "created_at" | "updated_at" = "created_at",
): Promise<CommentPage> {
  const hasMore = rows.length > size;
  const items = rows.slice(0, size);
  const emojis = await emojiMap(runtime, items);
  const images = await commentImagesById(getD1(runtime), items.map((row) => row.id));
  return {
    items: items.map((row) => mapComment(row, viewerId, emojis, images)),
    nextCursor:
      hasMore && items.length
        ? encodeCursor(
            items[items.length - 1][cursorField],
            items[items.length - 1].id,
          )
        : null,
  };
}

function clampPageSize(value: number): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(20, Math.floor(value)))
    : 20;
}

function encodeCursor(createdAt: string, id: number): string {
  return encodeURIComponent(`${createdAt}|${id}`);
}

function decodeCursor(
  value: string | null,
): { createdAt: string; id: number } | null {
  if (!value) return null;
  const decoded = decodeURIComponent(value);
  const split = decoded.lastIndexOf("|");
  const id = Number(decoded.slice(split + 1));
  if (split <= 0 || !Number.isSafeInteger(id) || id <= 0)
    throw new UiHttpError(400, "comment.error.invalidCursor");
  return { createdAt: decoded.slice(0, split), id };
}
