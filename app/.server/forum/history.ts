import type { ArchiveUser } from "@/lib/dto/db/user-access";
import type { ForumHistory, ForumHistoryEntry, ForumImage, ForumTarget } from "@/lib/forum";
import { FORUM_PAGE_SIZE, forumPage } from "@/lib/forum";
import { auditRecord } from "@/lib/entity-audit";
import { imageColumns } from "./images";
import { checkPermission } from "./mutations";
import { contentImages, rawContent, rawTopic } from "./queries";
import type { ForumRuntime } from "./runtime";

// Keep these expressions aligned with idx_auth_audit_logs_forum_target. The
// caller supplies SQL columns or placeholders, never request values.
export const forumAuditEvents = "a.event_type IN ('forum_edit','forum_delete') AND json_valid(a.detail_json)";
export function forumAuditTarget(typeSql: string, idSql: string) {
  return `${forumAuditEvents}
    AND json_extract(a.detail_json,'$.targets[0].type')=${typeSql}
    AND CAST(json_extract(a.detail_json,'$.targets[0].id') AS TEXT)=CAST(${idSql} AS TEXT)`;
}

export async function forumHistory(ctx: ForumRuntime, actor: ArchiveUser, target: ForumTarget, requested = 1, entryId?: number): Promise<ForumHistory> {
  checkPermission(actor, "forum.content.moderate_any");
  const content = await rawContent(ctx, target);
  if (content.kind === "post" && content.post_number === 1) target = { kind: "topic", id: content.topic_id };
  const type = `forum_${target.kind}`;
  const where = forumAuditTarget("?", "?");
  const binds = [type, String(target.id)];
  const { total, newer } = (await ctx.db.prepare(`SELECT COUNT(*) AS total,
    COUNT(*) FILTER (WHERE a.id>?) AS newer FROM auth_audit_logs a WHERE ${where}`)
    .bind(entryId ?? null, ...binds).first<{ total: number; newer: number }>())!;
  const page = Math.min(entryId ? 1 + Math.floor(newer / FORUM_PAGE_SIZE) : forumPage(requested),
    Math.max(1, Math.ceil(total / FORUM_PAGE_SIZE)));
  const rows = await ctx.db.prepare(`SELECT a.id,a.user_id,a.event_type,a.detail_json,a.created_at,u.display_name
    FROM auth_audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`)
    .bind(...binds, FORUM_PAGE_SIZE, (page - 1) * FORUM_PAGE_SIZE)
    .all<{ id: number; user_id: number | null; event_type: string; detail_json: string; created_at: string; display_name: string | null }>();
  const items: ForumHistoryEntry[] = rows.results.map((row) => {
    const detail = auditRecord(JSON.parse(row.detail_json));
    const identity = auditRecord(detail?.actor);
    return {
      id: row.id, operation: row.event_type === "forum_delete" ? "delete" : "edit",
      actor: { id: typeof identity?.userId === "number" ? identity.userId : row.user_id, name: String(identity?.displayName ?? row.display_name ?? "系统") },
      createdAt: row.created_at, before: auditRecord(detail?.before), after: auditRecord(detail?.after),
    };
  });
  // An edit can detach an image. Resolve surviving files once for the page,
  // leaving the order and offsets in each historical version intact.
  const imageIds = new Set<string>();
  for (const { before, after } of items) {
    for (const version of [before, after]) {
      for (const image of version?.images ?? []) imageIds.add(image.id);
    }
  }
  const images = imageIds.size
    ? (await ctx.db.prepare(`SELECT ${imageColumns} FROM forum_images
        WHERE status='ready' AND id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify([...imageIds])).all<ForumImage>()).results
    : [];
  return { target, topicId: content.topic_id, state: content.status, total, page, pageSize: FORUM_PAGE_SIZE, items, images,
    current: page === 1 && !content.public && content.status !== "deleted" ? {
      title: target.kind === "topic" ? (await rawTopic(ctx, content.topic_id)).title : null,
      authorName: content.author_name, createdAt: content.created_at, body: content.body, images: contentImages(content),
    } : null,
  };
}
