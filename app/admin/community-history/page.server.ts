import { preferredName } from "@/lib/i18n/content-names";
import { requireAnyPagePermission } from "@/app/.server/auth/authorize";
import { commentTargetReadCondition } from "@/app/.server/db/comment-visibility";
import { runtimeContext } from "@/app/.server/router-context";
import { hasPermission } from "@/lib/authz/permissions";
import { communityHistoryPermissions, type CommunityHistoryKind } from "@/lib/community-history";
import type { CommentImage } from "@/lib/comment-images";
import type { CommentTarget } from "@/lib/comment-target";
import { forumPage } from "@/lib/forum";
import type { LoaderFunctionArgs } from "react-router";

type Source = CommentTarget["kind"] | "timeline_status" | "timeline_reply";
type Version = { body: string | null; images?: { id: string }[] };
type HistoryRow = {
  logId: number;
  kind: CommunityHistoryKind;
  id: number;
  source: Source;
  sourceId: number;
  subject: string | null;
  originalSubject: string | null;
  rootId: number | null;
  replyTo: number | null;
  actor: string;
  author: string;
  published: string;
  at: string;
  operation: "edit" | "delete" | "hide" | "restore";
  previous: string;
  next: string | null;
};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const viewer = await requireAnyPagePermission(runtime, "/admin/community-history", communityHistoryPermissions);
  const params = new URL(request.url).searchParams;
  const query = params.get("q")?.trim().slice(0, 200) ?? "";
  const source = params.get("source") ?? "";
  const action = params.get("action") ?? "";
  const kind = params.get("kind") ?? "";
  const id = Number(params.get("id"));
  const exact: { kind: CommunityHistoryKind; id: number } | null =
    (kind === "comment" || kind === "timeline_status" || kind === "timeline_reply") && Number.isSafeInteger(id) && id > 0
      ? { kind, id } : null;
  const sources: Source[] = [];
  const conditions: string[] = [];
  const binds: (string | number)[] = [];
  const canReviewComments = hasPermission(viewer, "comment.manage_any");
  if (canReviewComments) {
    sources.push("work", "creator", "character", "catalog");
    const access = commentTargetReadCondition(viewer);
    conditions.push(`(a.event_type IN ('comment_edit','comment_delete','comment_moderation') AND c.id IS NOT NULL AND ${access.sql})`);
    binds.push(...access.binds);
  }
  if (hasPermission(viewer, "timeline.status.moderate_any")) {
    sources.push("timeline_status");
    conditions.push(`(a.event_type IN ('timeline_status_delete','timeline_moderation') AND a.kind='timeline_status')`);
  }
  if (hasPermission(viewer, "timeline.reply.moderate_any")) {
    sources.push("timeline_reply");
    conditions.push(`(a.event_type IN ('timeline_reply_delete','timeline_reply_moderation') AND a.kind='timeline_reply')`);
  }

  // Match the two community indexes in 0077. The oldest edits have no author
  // snapshot, so use the live row for missing attribution and location only.
  const history = `WITH logs AS (
    SELECT id AS logId, user_id, created_at, event_type, detail_json AS d,
      json_extract(detail_json,'$.targets[0].type') AS kind,
      CAST(json_extract(detail_json,'$.targets[0].id') AS INTEGER) AS id
    FROM auth_audit_logs WHERE event_type IN ('comment_edit','comment_delete','comment_moderation',
      'timeline_status_delete','timeline_moderation','timeline_reply_delete','timeline_reply_moderation')
      AND json_valid(detail_json) AND json_type(detail_json,'$.before')='object'
  ), entries AS (
    SELECT a.logId, a.id, a.kind, a.created_at AS at, json_extract(a.d,'$.operation') AS operation,
      COALESCE(json_extract(a.d,'$.actor.displayName'), actor.display_name) AS actor,
      COALESCE(json_extract(a.d,'$.before.authorName'), author.display_name) AS author,
      COALESCE(json_extract(a.d,'$.before.createdAt'), c.created_at) AS published,
      CASE WHEN c.work_id IS NOT NULL THEN 'work' WHEN c.creator_id IS NOT NULL THEN 'creator'
        WHEN c.character_id IS NOT NULL THEN 'character' WHEN c.catalog_id IS NOT NULL THEN 'catalog' ELSE a.kind END AS source,
      COALESCE(c.work_id,c.creator_id,c.character_id,c.catalog_id,json_extract(a.d,'$.eventId')) AS sourceId,
      COALESCE(NULLIF(w.chinese_title,''),w.original_title,cr.name,ch.primary_name,cat.title) AS subject,
      COALESCE(w.original_title,ch.original_name) AS originalSubject,
      c.root_comment_id AS rootId, c.reply_to_comment_id AS replyTo,
      json_extract(a.d,'$.before') AS previous, json_extract(a.d,'$.after') AS next
    FROM logs a
      LEFT JOIN comments c ON a.kind='comment' AND c.id=a.id
      LEFT JOIN works w ON w.id=c.work_id LEFT JOIN creators cr ON cr.id=c.creator_id
      LEFT JOIN characters ch ON ch.id=c.character_id LEFT JOIN catalogs cat ON cat.id=c.catalog_id
      LEFT JOIN users author ON author.id=c.user_id LEFT JOIN users actor ON actor.id=a.user_id
    WHERE ${conditions.join(" OR ")}
  )`;
  const filter: string[] = [];
  if (exact) {
    filter.push("kind=? AND id=?");
    binds.push(exact.kind, exact.id);
  }
  if (source && !exact) {
    filter.push("source=?");
    binds.push(source);
  }
  if (action) {
    filter.push("operation=?");
    binds.push(action);
  }
  if (query) {
    const numeric = query.replace(/^#(?=\d+$)/, "");
    filter.push(`(CAST(id AS TEXT)=? OR CAST(sourceId AS TEXT)=? OR CAST(rootId AS TEXT)=? OR instr(lower(subject),lower(?))>0 OR instr(lower(originalSubject),lower(?))>0
      OR instr(lower(author),lower(?))>0 OR instr(lower(actor),lower(?))>0
      OR instr(lower(json_extract(previous,'$.body')),lower(?))>0 OR instr(lower(json_extract(next,'$.body')),lower(?))>0)`);
    binds.push(numeric, numeric, numeric, query, query, query, query, query, query);
  }
  const from = `FROM entries${filter.length ? " WHERE " + filter.join(" AND ") : ""}`;
  const total = await runtime.db.prepare(`${history} SELECT COUNT(*) AS total ${from}`).bind(...binds).first<number>("total") ?? 0;
  const pageSize = 30;
  const page = Math.min(forumPage(params.get("page")), Math.max(1, Math.ceil(total / pageSize)));
  const rows = await runtime.db.prepare(`${history} SELECT * ${from} ORDER BY logId DESC LIMIT ? OFFSET ?`)
    .bind(...binds, pageSize, (page - 1) * pageSize).all<HistoryRow>();
  const imageIds = new Set<string>();
  function version(json: string) {
    const value: Version = JSON.parse(json);
    const images = (value.images ?? []).map(image => image.id);
    for (const id of images) imageIds.add(id);
    return { body: value.body, images };
  }
  const items = rows.results.map(({ previous, next, subject, originalSubject, ...row }) => ({
    ...row, subject: preferredName(runtime.uiLocale, subject, originalSubject) || null,
    before: version(previous), after: row.operation === "edit" && next ? version(next) : null,
  }));
  const images = imageIds.size ? (await runtime.db.prepare(`SELECT id,('/api/comments/images/'||id) AS url,width,height,size,format
    FROM comment_images WHERE status='ready' AND id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...imageIds])).all<CommentImage>()).results : [];
  return { locale: runtime.uiLocale, items, images, page, pageSize, total, query, source, action, exact, sources, canReviewComments };
}
