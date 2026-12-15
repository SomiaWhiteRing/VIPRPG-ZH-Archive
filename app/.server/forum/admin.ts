import { translate } from "@/lib/i18n/core";
import { DEFAULT_UI_LOCALE, type UiLocale } from "@/lib/i18n/locale";
import { hasPermission } from "@/lib/authz/permissions";
import type {
  AdminForumTag,
  ForumAdminDetail,
  ForumAdminRow,
} from "@/lib/dto/forum/admin";
import type { ForumPage, ForumTarget } from "@/lib/forum";
import {
  FORUM_PAGE_SIZE,
  forumPage,
  forumTagError,
  forumTagKey,
  normalizeForumTag,
} from "@/lib/forum";
import type { ForumRuntime } from "./runtime";
import { forumAuditEvents, forumAuditTarget } from "./history";

import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { HttpError } from "@/lib/http";
import {
  checkPermission,
  conflict,
  forumActorSql,
  forumText,
} from "./mutations";
import {
  contentImages,
  forumViewer,
  mapTopic,
  rawContent,
  rawTopic,
  topicTags,
  unavailable,
} from "./queries";

function beforeDelete(field: "title" | "body", typeSql: string, idSql: string) {
  return `(SELECT json_extract(a.detail_json,'$.before.${field}') FROM auth_audit_logs a
    WHERE ${forumAuditTarget(typeSql, idSql)} AND a.event_type='forum_delete' ORDER BY a.id DESC LIMIT 1)`;
}

export async function adminForumList(
  ctx: ForumRuntime,
  actor: ArchiveUser,
  input: { view: string; query?: string; state?: string; page: number },
): Promise<ForumPage<ForumAdminRow>> {
  const moderate = hasPermission(actor, "forum.content.moderate_any");
  if (!moderate && !hasPermission(actor, "forum.topic.sage_any"))
    checkPermission(actor, "forum.topic.feature_any");
  if (input.view !== "topics" && !moderate)
    throw new HttpError(403, "没有此视图权限。");
  const query = (input.query ?? "").trim().slice(0, 200),
    state = input.state ?? "";
  const history = input.view === "history";
  const title = moderate
    ? `CASE WHEN t.status='deleted' THEN COALESCE(${beforeDelete("title", "'forum_topic'", "t.id")},t.title) ELSE t.title END`
    : "t.title";
  const postBody = moderate
    ? `CASE WHEN p.status='deleted' THEN COALESCE(${beforeDelete("body", "CASE WHEN p.post_number=1 THEN 'forum_topic' ELSE 'forum_post' END", "CASE WHEN p.post_number=1 THEN t.id ELSE p.id END")},p.body) ELSE p.body END`
    : "p.body";
  let source: string;
  if (history)
    source = `SELECT a.id AS auditId,CAST(json_extract(a.detail_json,'$.targets[0].id') AS INTEGER) AS id,
    substr(json_extract(a.detail_json,'$.targets[0].type'),7) AS kind,t.id AS topicId,
    json_extract(a.detail_json,'$.before.postNumber') AS postNumber,
    COALESCE(json_extract(a.detail_json,'$.before.title'),${title}) AS title,
    json_extract(a.detail_json,'$.before.body') AS body,
    COALESCE(json_extract(a.detail_json,'$.before.authorName'),u.display_name,'') AS author,
    COALESCE(json_extract(a.detail_json,'$.actor.displayName'),u.display_name) AS actor,
    CASE WHEN a.event_type='forum_delete' THEN 'deleted' ELSE 'edited' END AS state,a.created_at AS createdAt,
    json_extract(a.detail_json,'$.after.title') AS afterTitle,json_extract(a.detail_json,'$.after.body') AS afterBody,
    json_extract(a.detail_json,'$.before.tags') AS beforeTags,json_extract(a.detail_json,'$.after.tags') AS afterTags
    FROM auth_audit_logs a JOIN forum_topics t ON t.id=json_extract(a.detail_json,'$.before.topicId')
    LEFT JOIN users u ON u.id=a.user_id WHERE ${forumAuditEvents}
    AND json_extract(a.detail_json,'$.targets[0].type') IN ('forum_topic','forum_post','forum_comment')`;
  else if (input.view === "reports")
    source = `SELECT r.id AS reportId,r.reason,r.explanation,reporter.display_name AS reporter,r.created_at AS createdAt,
    r.target_id AS id,r.target_kind AS kind,r.topic_id AS topicId,COALESCE(p.post_number,1) AS postNumber,${title} AS title,
    COALESCE(CASE WHEN COALESCE(c.status,p.status,t.status)='deleted'
      THEN ${beforeDelete("body", "'forum_'||r.target_kind", "r.target_id")} END,c.body,p.body,root.body,'') AS body,
    COALESCE(c.status,p.status,t.status) AS state,u.display_name AS author
    FROM forum_content_reports r JOIN forum_topics t ON t.id=r.topic_id JOIN users reporter ON reporter.id=r.user_id
    LEFT JOIN forum_posts p ON p.id=r.post_id LEFT JOIN forum_posts root ON root.topic_id=t.id AND root.post_number=1
    LEFT JOIN forum_post_comments c ON c.id=r.comment_id JOIN users u ON u.id=COALESCE(c.user_id,p.user_id,t.user_id) WHERE r.status='pending'
    UNION ALL SELECT r.id,r.reason,r.explanation,reporter.display_name,r.created_at,r.id,'message',0,0,peer.display_name,'','pending',peer.display_name
    FROM direct_message_reports r JOIN users reporter ON reporter.id=r.user_id JOIN users peer ON peer.id=r.peer_user_id WHERE r.status='pending'`;
  else if (input.view === "posts")
    source = `SELECT p.id,'post' AS kind,p.topic_id AS topicId,p.post_number AS postNumber,${title} AS title,${postBody} AS body,
    p.status AS state,u.display_name AS author,p.created_at AS createdAt FROM forum_posts p JOIN forum_topics t ON t.id=p.topic_id JOIN users u ON u.id=p.user_id
    UNION ALL SELECT c.id,'comment',p.topic_id,p.post_number,${title},
    CASE WHEN c.status='deleted' THEN COALESCE(${beforeDelete("body", "'forum_comment'", "c.id")},c.body) ELSE c.body END,
    c.status,u.display_name,c.created_at FROM forum_post_comments c JOIN forum_posts p ON p.id=c.post_id JOIN forum_topics t ON t.id=p.topic_id JOIN users u ON u.id=c.user_id`;
  else
    source = `SELECT t.id,'topic' AS kind,t.id AS topicId,1 AS postNumber,${title} AS title,${postBody} AS body,t.status AS state,u.display_name AS author,t.updated_at AS createdAt,t.locked,t.featured_at AS featured,
    t.reply_count AS replies,
    (SELECT group_concat(g.name,' / ') FROM forum_topic_tags x JOIN forum_tags g ON g.id=x.tag_id WHERE x.topic_id=t.id AND g.status<>'hidden') AS tags
    FROM ${moderate ? "forum_topics" : "forum_public_topics"} t JOIN forum_posts p ON p.topic_id=t.id AND p.post_number=1 JOIN users u ON u.id=t.user_id`;
  const where = `WHERE (?1='' OR state=?1) AND (?2='' OR instr(lower(title),lower(?2))>0 OR instr(lower(body),lower(?2))>0
    OR instr(lower(author),lower(?2))>0 OR CAST(id AS TEXT)=?2 OR CAST(topicId AS TEXT)=?2
    OR EXISTS(SELECT 1 FROM forum_topic_tags x JOIN forum_tags g ON g.id=x.tag_id WHERE x.topic_id=rows.topicId ${moderate ? "" : "AND g.status<>'hidden'"} AND instr(g.name_key,lower(?2))>0)
    ${history ? `OR instr(lower(actor),lower(?2))>0 OR instr(lower(afterTitle),lower(?2))>0 OR instr(lower(afterBody),lower(?2))>0
      OR EXISTS(SELECT 1 FROM json_each(beforeTags) WHERE instr(lower(json_extract(value,'$.name')),lower(?2))>0)
      OR EXISTS(SELECT 1 FROM json_each(afterTags) WHERE instr(lower(json_extract(value,'$.name')),lower(?2))>0)` : ""})`;
  const total = (await ctx.db
    .prepare(`WITH rows AS(${source}) SELECT COUNT(*) AS n FROM rows ${where}`)
    .bind(state, query)
    .first<{ n: number }>())!.n;
  const page = Math.min(
    forumPage(input.page),
    Math.max(1, Math.ceil(total / FORUM_PAGE_SIZE)),
  );
  const columns = history ? `auditId,id,kind,topicId,postNumber,title,substr(body,1,250) AS body,author,actor,state,createdAt,
    CASE WHEN state='edited' AND afterTitle<>title THEN afterTitle END AS afterTitle,
    CASE WHEN state='edited' AND afterBody<>body THEN substr(afterBody,1,250) END AS afterBody` : "*";
  const order = history ? "auditId DESC" : `createdAt ${input.view === "reports" ? "ASC" : "DESC"},kind,id`;
  const rows = await ctx.db
    .prepare(
      `WITH rows AS(${source}) SELECT ${columns} FROM rows ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .bind(state, query, FORUM_PAGE_SIZE, (page - 1) * FORUM_PAGE_SIZE)
    .all<ForumAdminRow>();
  return { items: rows.results, total, page, pageSize: FORUM_PAGE_SIZE };
}
export async function adminForumDetail(
  ctx: ForumRuntime,
  actor: ArchiveUser,
  target: ForumTarget,
): Promise<ForumAdminDetail> {
  const viewer = forumViewer(actor)!;
  const { moderate } = viewer;
  if (!moderate && !viewer.sage) checkPermission(actor, "forum.topic.feature_any");
  const row = await rawContent(ctx, target),
    topic = await rawTopic(ctx, row.topic_id);
  if (!moderate && (target.kind !== "topic" || !topic.public)) unavailable();
  const tags = await topicTags(ctx, [topic.id]);
  const dto = mapTopic(topic, viewer, tags.get(topic.id) ?? []);
  const normalized =
    row.kind === "post" && row.post_number === 1
      ? { kind: "topic" as const, id: topic.id }
      : target;
  // Limited managers may see actions they can perform, but not report notes,
  // resolutions, or historical tag snapshots embedded in the same audit row.
  const auditEvents = [
    ...(viewer.feature ? ["forum_feature", "forum_unfeature", "forum_tags"] : []),
    ...(viewer.sage ? ["forum_sage", "forum_unsage"] : []),
  ];
  const auditDetail = moderate
    ? "a.detail_json"
    : "json_object('topicId',json_extract(a.detail_json,'$.topicId'),'action',substr(a.event_type,7))";
  const audit = await ctx.db
    .prepare(
      `SELECT a.id,u.display_name AS actor,a.event_type AS event,${auditDetail} AS detail,a.created_at AS createdAt
    FROM auth_audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.event_type LIKE 'forum_%'
    AND COALESCE(json_extract(a.detail_json,'$.topicId'),json_extract(a.detail_json,'$.context.topicId'))=?
    ${moderate ? "" : "AND a.event_type IN(SELECT value FROM json_each(?))"} ORDER BY a.id DESC LIMIT 50`,
    )
    .bind(topic.id, ...(moderate ? [] : [JSON.stringify(auditEvents)]))
    .all<ForumAdminDetail["audit"][number]>();
  const parent =
    target.kind === "comment"
      ? await rawContent(ctx, { kind: "post", id: row.post_id })
      : null;
  const deleted = moderate && (row.status === "deleted" || topic.status === "deleted" || parent?.status === "deleted")
    ? await ctx.db.prepare(`SELECT ${beforeDelete("title", "'forum_topic'", "?")} AS title,
        ${beforeDelete("body", "?", "?")} AS body, ${beforeDelete("body", "'forum_post'", "?")} AS parentBody`)
        .bind(topic.status === "deleted" ? String(topic.id) : null,
          `forum_${normalized.kind}`, row.status === "deleted" ? String(normalized.id) : null,
          parent?.status === "deleted" ? String(parent.id) : null)
        .first<{ title: string | null; body: string | null; parentBody: string | null }>()
    : null;
  return {
    target: normalized,
    topicRevision: dto.revision,
    title: deleted?.title ?? topic.title,
    body: deleted?.body ?? row.body,
    images: contentImages(row),
    state: row.status,
    locked: !!topic.locked,
    saged: !!topic.saged,
    featured: !!topic.featured_at,
    pinned: !!topic.pinned_at,
    publicHref: row.public
      ? target.kind === "comment"
        ? `/discussions/${topic.id}/comments/${row.id}`
        : `/discussions/${topic.id}/posts/${row.post_number}`
      : null,
    context: parent
      ? `#${parent.post_number}：${deleted?.parentBody ?? parent.body}`
      : `#${row.post_number}`,
    tags: dto.tags.map((t) => t.name),
    audit: audit.results,
  };
}

export async function adminForumTags(
  ctx: ForumRuntime,
  actor: ArchiveUser,
  input: { query?: string; state?: string; page: number },
): Promise<ForumPage<AdminForumTag>> {
  checkPermission(actor, "forum.tag.manage");
  const query = (input.query ?? "").trim(),
    state = input.state ?? "";
  const where =
    "WHERE (?='' OR instr(g.name_key,?)>0 OR CAST(g.id AS TEXT)=?) AND (?='' OR g.status=?)";
  const args = [query, forumTagKey(query), query, state, state];
  const total = (await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM forum_tags g ${where}`)
    .bind(...args)
    .first<{ n: number }>())!.n;
  const page = Math.min(
    forumPage(input.page),
    Math.max(1, Math.ceil(total / FORUM_PAGE_SIZE)),
  );
  const rows = await ctx.db
    .prepare(
      `SELECT g.id,g.name,g.status AS state,g.revision,u.display_name AS creator,g.updated_at AS updatedAt,
    (SELECT COUNT(*) FROM forum_topic_tags x WHERE x.tag_id=g.id) AS affectedCount,
    (SELECT COUNT(*) FROM forum_topic_tags x JOIN forum_public_topics t ON t.id=x.topic_id WHERE x.tag_id=g.id) AS count
    FROM forum_tags g JOIN users u ON u.id=g.user_id ${where} ORDER BY count DESC,g.id LIMIT ? OFFSET ?`,
    )
    .bind(...args, FORUM_PAGE_SIZE, (page - 1) * FORUM_PAGE_SIZE)
    .all<AdminForumTag>();
  return { items: rows.results, total, page, pageSize: FORUM_PAGE_SIZE };
}
export async function manageForumTag(
  ctx: ForumRuntime,
  actor: ArchiveUser,
  input: Record<string, unknown>,
  locale: UiLocale = DEFAULT_UI_LOCALE,
) {
  checkPermission(actor, "forum.tag.manage", locale);
  const id = Number(input.id);
  if (!Number.isSafeInteger(id) || id < 1)
    throw new HttpError(400, translate(locale, "admin.discussions.invalidTag"));
  const row = await ctx.db
    .prepare("SELECT * FROM forum_tags WHERE id=?")
    .bind(id)
    .first<{
      id: number;
      name: string;
      name_key: string;
      status: string;
      revision: string;
    }>();
  if (!row) unavailable();
  if (row.revision !== input.revision) conflict(locale);
  const reason = forumText(input.reason, 1000, "原因", translate(locale, "admin.discussions.reasonLength")),
    action = input.action;
  if (
    !["rename", "merge", "disable", "hide", "restore"].includes(String(action))
  )
    throw new HttpError(400, translate(locale, "admin.discussions.invalidAction"));
  let name = row.name,
    key = row.name_key,
    target: { id: number; revision: string; name: string } | null = null;
  if (action === "rename") {
    name = forumText(input.name, 200, "TAG 名称", translate(locale, "admin.discussions.tagLength"));
    const error = forumTagError(name, locale);
    if (error) throw new HttpError(400, error);
    name = normalizeForumTag(name);
    key = forumTagKey(name);
    if (
      await ctx.db
        .prepare("SELECT id FROM forum_tags WHERE name_key=? AND id<>?")
        .bind(key, id)
        .first()
    )
      throw new HttpError(409, translate(locale, "admin.discussions.duplicateTag"));
  }
  if (action === "merge") {
    target = await ctx.db
      .prepare(
        "SELECT id,revision,name FROM forum_tags WHERE id=? AND status='active' AND id<>?",
      )
      .bind(Number(input.targetId) || 0, id)
      .first();
    if (!target) throw new HttpError(400, translate(locale, "admin.discussions.invalidTagTarget"));
    if (target.revision !== input.targetRevision) conflict(locale);
  }
  const token = crypto.randomUUID(),
    db = ctx.db;
  const guard = "EXISTS(SELECT 1 FROM forum_tags WHERE id=? AND revision=?)";
  const state =
    action === "disable"
      ? "disabled"
      : action === "hide"
        ? "hidden"
        : action === "restore"
          ? "active"
          : row.status;
  const statements = [
    db
      .prepare(
        `UPDATE forum_tags SET revision=?,name=?,name_key=?,status=?,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND revision=? AND ${forumActorSql("forum.tag.manage")}
    ${target ? "AND EXISTS(SELECT 1 FROM forum_tags WHERE id=? AND revision=? AND status='active')" : ""}
    AND NOT EXISTS(SELECT 1 FROM forum_tags WHERE id<>? AND name_key=?)`,
      )
      .bind(
        token,
        name,
        key,
        state,
        id,
        row.revision,
        actor.id,
        ...(target ? [target.id, target.revision] : []),
        id,
        key,
      ),
  ];
  statements.push(
    db
      .prepare(
        `UPDATE forum_topics SET revision=?,updated_at=CURRENT_TIMESTAMP WHERE id IN(SELECT topic_id FROM forum_topic_tags WHERE tag_id=?) AND ${guard}`,
      )
      .bind(token, id, id, token),
  );
  if (target) {
    // Keep the target's position on duplicate topics; otherwise keep the source position.
    statements.push(
      db
        .prepare(
          `DELETE FROM forum_topic_tags WHERE tag_id=? AND topic_id IN(SELECT topic_id FROM forum_topic_tags WHERE tag_id=?) AND ${guard}`,
        )
        .bind(id, target.id, id, token),
    );
    statements.push(
      db
        .prepare(
          `UPDATE forum_topic_tags SET tag_id=? WHERE tag_id=? AND ${guard}`,
        )
        .bind(target.id, id, id, token),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO auth_audit_logs(user_id,event_type,detail_json) SELECT ?,'forum_tag_manage',? WHERE ${guard}`,
      )
      .bind(
        actor.id,
        JSON.stringify({
          tagId: id,
          action,
          reason,
          before: row,
          after: {
            name,
            state,
            targetId: target?.id,
            targetName: target?.name,
          },
        }),
        id,
        token,
      ),
  );
  if (target)
    statements.push(
      db
        .prepare("DELETE FROM forum_tags WHERE id=? AND revision=?")
        .bind(id, token),
    );
  const results = await db.batch(statements);
  if (!results[0].meta.changes) conflict(locale);
}
