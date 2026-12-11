import { emojiText } from "@/lib/face-emojis";
import type { UiLocale } from "@/lib/i18n/locale";
import type { ForumImage, ForumPage, ForumTopic } from "@/lib/forum";
import type { PublicSearchPage } from "@/lib/dto/forum/activity";
import {
  FORUM_COMMENT_PAGE_SIZE,
  FORUM_PAGE_SIZE,
  FORUM_POST_PAGE_SIZE,
  forumPage,
} from "@/lib/forum";
import type { PublicForumContent } from "@/lib/forum-public";
import { publicContentDto, publicTopicDto } from "@/lib/forum-public";
import type { HomeForumTopic } from "@/lib/forum-public";
import {
  FORUM_SEARCH_PAGE_SIZE,
  forumSearchPhrase,
} from "@/lib/forum-search-index";
import { HttpError } from "@/lib/http";
import { hiddenPostAuthorSql } from "@/app/.server/db/user-blocks";
import { imageColumns } from "./images";
import type { ContentRow } from "./queries";
import {
  author,
  contentSql,
  mapContent,
  mapTopic,
  rawTopic,
  topicTags,
  unavailable,
} from "./queries";
import type { ForumRuntime } from "./runtime";

export function cursorId(raw: string | null): number {
  if (raw === null || raw === "") return Number.MAX_SAFE_INTEGER;
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new HttpError(400, "分页位置无效。");
  return Number(raw);
}

export async function forumPostPage(
  ctx: ForumRuntime,
  topicId: number,
  requested: number,
  onlyAuthor = false,
) {
  const row = await rawTopic(ctx, topicId);
  if (!row.public) unavailable();
  const total = onlyAuthor
    ? (await ctx.db
        .prepare("SELECT COUNT(*) AS n FROM forum_posts WHERE topic_id=? AND user_id=?")
        .bind(topicId, row.user_id)
        .first<{ n: number }>())!.n
    : row.next_post_number - 1;
  const page = Math.min(
    forumPage(requested),
    Math.max(1, Math.ceil(total / FORUM_POST_PAGE_SIZE)),
  );
  const low = (page - 1) * FORUM_POST_PAGE_SIZE + 1;
  const data = await ctx.db
    .prepare(
      onlyAuthor
        ? `${contentSql("post", 0, true)} WHERE p.topic_id=? AND p.user_id=? ORDER BY p.post_number LIMIT ? OFFSET ?`
        : `${contentSql("post", 0, true)} WHERE p.topic_id=? AND p.post_number BETWEEN ? AND ? ORDER BY p.post_number`,
    )
    .bind(...(onlyAuthor
      ? [topicId, row.user_id, FORUM_POST_PAGE_SIZE, low - 1]
      : [topicId, low, low + FORUM_POST_PAGE_SIZE - 1]))
    .all<ContentRow>();
  const tags = await topicTags(ctx, [topicId]);
  const topic = mapTopic(row, null, tags.get(topicId) ?? []);
  const ids = JSON.stringify(
    data.results.filter((p) => p.public).map((p) => p.id),
  );
  const images = await ctx.db
    .prepare(
      `SELECT post_id,${imageColumns} FROM forum_images WHERE post_id IN(SELECT value FROM json_each(?)) AND status='ready' ORDER BY post_id,position`,
    )
    .bind(ids)
    .all<ForumImage & { post_id: number }>();
  const likes = await ctx.db
    .prepare(
      `SELECT post_id,COUNT(*) AS n FROM forum_post_likes WHERE post_id IN(SELECT value FROM json_each(?)) GROUP BY post_id`,
    )
    .bind(ids)
    .all<{ post_id: number; n: number }>();
  const imageMap = new Map<number, ForumImage[]>();
  for (const { post_id, ...image } of images.results) {
    const list = imageMap.get(post_id) ?? [];
    list.push(image);
    imageMap.set(post_id, list);
  }
  const likeMap = new Map(likes.results.map((r) => [r.post_id, r.n]));
  await assertPublicTopic(ctx, topicId);
  return {
    topic: publicTopicDto(topic),
    posts: {
      page,
      pageSize: FORUM_POST_PAGE_SIZE,
      total,
      items: data.results.map((post) => ({
        ...publicContentDto(mapContent(post, topic, null)),
        images: imageMap.get(post.id) ?? [],
        likes: likeMap.get(post.id) ?? 0,
        commentsAvailable:
          post.status !== "hidden" && post.author_status !== "disabled",
        comments: {
          items: [],
          total: 0,
          page: 1,
          pageSize: FORUM_COMMENT_PAGE_SIZE,
        },
      })),
    },
  };
}

export async function assertPublicTopic(ctx: ForumRuntime, id: number) {
  if (
    !(await ctx.db
      .prepare("SELECT id FROM forum_public_topics WHERE id=?")
      .bind(id)
      .first())
  )
    unavailable();
}

function parentQuery(ids: number[]) {
  if (
    !ids.length ||
    ids.length > FORUM_POST_PAGE_SIZE ||
    ids.some((id) => !Number.isSafeInteger(id) || id < 1) ||
    new Set(ids).size !== ids.length
  )
    throw new HttpError(400, "楼层集合无效。");
  return JSON.stringify(ids);
}

export async function forumPreviews(
  ctx: ForumRuntime,
  topicId: number,
  ids: number[],
) {
  const selected = parentQuery(ids);
  const [parents, comments] = (await ctx.db.batch([
    ctx.db
      .prepare(
        `SELECT p.id,p.next_comment_number,t.locked,p.status,u.status AS author_status
    FROM forum_posts p JOIN forum_public_topics t ON t.id=p.topic_id JOIN users u ON u.id=p.user_id
    WHERE p.topic_id=? AND p.id IN(SELECT value FROM json_each(?))`,
      )
      .bind(topicId, selected),
    ctx.db
      .prepare(
        `${contentSql("comment", 0, true)}
      WHERE p.topic_id=? AND c.post_id IN(SELECT value FROM json_each(?)) AND c.comment_number<=5
        AND p.status<>'hidden' AND pu.status IN('active','deleted') ORDER BY c.post_id,c.comment_number`,
      )
      .bind(topicId, selected),
  ])) as [
    D1Result<{
      id: number;
      next_comment_number: number;
      locked: number;
      status: string;
      author_status: string;
    }>,
    D1Result<ContentRow>,
  ];
  if (parents.results.length !== ids.length) unavailable();
  const allowed = parents.results.filter(
    (p) => p.status !== "hidden" && p.author_status !== "disabled",
  );
  const context = {
    locked: !!parents.results[0]?.locked,
    capabilities: {},
  } as ForumTopic;
  const grouped = new Map<number, PublicForumContent[]>();
  for (const row of comments.results) {
    const list = grouped.get(row.post_id) ?? [];
    list.push(publicContentDto(mapContent(row, context, null)));
    grouped.set(row.post_id, list);
  }
  return parents.results.map((p) => ({
    postId: p.id,
    available: allowed.some((a) => a.id === p.id),
    comments: {
      items: grouped.get(p.id) ?? [],
      total: allowed.some((a) => a.id === p.id) ? p.next_comment_number - 1 : 0,
      page: 1,
      pageSize: FORUM_COMMENT_PAGE_SIZE,
    },
  }));
}

export async function publicCommentPage(
  ctx: ForumRuntime,
  postId: number,
  requested: number,
): Promise<ForumPage<PublicForumContent>> {
  const parent = await ctx.db
    .prepare(
      `SELECT p.next_comment_number,p.topic_id,t.locked FROM forum_posts p
    JOIN forum_public_topics t ON t.id=p.topic_id JOIN users u ON u.id=p.user_id
    WHERE p.id=? AND p.status<>'hidden' AND u.status IN('active','deleted')`,
    )
    .bind(postId)
    .first<{ next_comment_number: number; topic_id: number; locked: number }>();
  if (!parent) unavailable();
  const total = parent.next_comment_number - 1;
  const page = Math.min(
    forumPage(requested),
    Math.max(1, Math.ceil(total / FORUM_COMMENT_PAGE_SIZE)),
  );
  const rows = await ctx.db
    .prepare(
      `${contentSql("comment", 0, true)} WHERE c.post_id=? AND c.comment_number BETWEEN ? AND ? ORDER BY c.comment_number`,
    )
    .bind(
      postId,
      (page - 1) * FORUM_COMMENT_PAGE_SIZE + 1,
      page * FORUM_COMMENT_PAGE_SIZE,
    )
    .all<ContentRow>();
  if (
    !(await ctx.db
      .prepare(
        `SELECT p.id FROM forum_posts p JOIN forum_public_topics t ON t.id=p.topic_id JOIN users u ON u.id=p.user_id WHERE p.id=? AND p.status<>'hidden' AND u.status IN('active','deleted')`,
      )
      .bind(postId)
      .first())
  )
    unavailable();
  return {
    items: rows.results.map((row) =>
      publicContentDto(
        mapContent(row, { locked: !!parent.locked } as ForumTopic, null),
      ),
    ),
    total,
    page,
    pageSize: FORUM_COMMENT_PAGE_SIZE,
  };
}

export function forumSearchStatements(
  ctx: ForumRuntime,
  input: { query: string; tags: number[]; featured: boolean },
) {
  const phrase = `{title body}:${forumSearchPhrase(input.query)} AND scope:public`;
  const source = `FROM forum_search_index f JOIN forum_search_documents d ON d.id=f.rowid
    LEFT JOIN forum_posts p ON p.id=d.post_id LEFT JOIN forum_post_comments c ON c.id=d.comment_id
    LEFT JOIN forum_posts parent ON parent.id=c.post_id JOIN forum_topics t ON t.id=COALESCE(p.topic_id,parent.topic_id)
    JOIN users u ON u.id=COALESCE(p.user_id,c.user_id)
    WHERE forum_search_index MATCH ?
      AND (EXISTS(SELECT 1 FROM forum_public_posts visible_post WHERE visible_post.id=p.id)
        OR EXISTS(SELECT 1 FROM forum_public_comments visible_comment WHERE visible_comment.id=c.id))
      ${input.featured ? "AND t.featured_at IS NOT NULL" : ""}
      ${input.tags.length ? `AND (SELECT COUNT(*) FROM forum_topic_tags x JOIN forum_tags g ON g.id=x.tag_id
        WHERE x.topic_id=t.id AND g.status<>'hidden' AND x.tag_id IN(SELECT value FROM json_each(?)))=?` : ""}`;
  const bindings = input.tags.length ? [phrase, JSON.stringify(input.tags), input.tags.length] : [phrase];
  const count = ctx.db.prepare(`SELECT COUNT(*) AS count ${source}`).bind(...bindings);
  return { source, bindings, count };
}

export async function indexedForumSearch(
  ctx: ForumRuntime,
  input: { query: string; tags: number[]; featured: boolean; page: number; locale?: UiLocale },
): Promise<PublicSearchPage> {
  if (input.tags.length > 5) throw new HttpError(400, "最多选择 5 个 TAG。");
  if (!input.query.trim())
    return { items: [], total: 0, page: 1, pageSize: FORUM_SEARCH_PAGE_SIZE };
  const { source, bindings, count } = forumSearchStatements(ctx, input);
  const total = (await count.first<{ count: number }>())!.count;
  const page = Math.min(
    forumPage(input.page),
    Math.max(1, Math.ceil(total / FORUM_SEARCH_PAGE_SIZE)),
  );
  const rows = await ctx.db
    .prepare(
      `SELECT d.post_id,d.comment_id,
    COALESCE(p.topic_id,parent.topic_id) AS topic_id,COALESCE(p.post_number,parent.post_number) AS post_number,
    t.title,COALESCE(p.body,c.body) AS snippet,COALESCE(p.created_at,c.created_at) AS created_at,
    u.id AS user_id,u.display_name,u.status AS user_status,u.avatar_blob_sha256
    ${source} ORDER BY f.rowid DESC LIMIT ? OFFSET ?`,
    )
    .bind(
      ...bindings,
      FORUM_SEARCH_PAGE_SIZE,
      (page - 1) * FORUM_SEARCH_PAGE_SIZE,
    )
    .all<{
      post_id: number | null;
      comment_id: number | null;
      topic_id: number;
      post_number: number;
      title: string;
      snippet: string;
      created_at: string;
      user_id: number;
      display_name: string;
      user_status: string;
      avatar_blob_sha256: string | null;
    }>();
  return {
    items: rows.results.map((r) => ({
      id: r.post_id ?? r.comment_id!,
      kind: r.post_id ? "post" : "comment",
      topicId: r.topic_id,
      title: r.title,
      snippet: emojiText(r.snippet, input.locale).slice(0,180),
      createdAt: r.created_at,
      author: author(
        r.user_id,
        r.display_name,
        r.avatar_blob_sha256,
        r.user_status,
      ),
      href: r.post_id
        ? `/discussions/${r.topic_id}/posts/${r.post_number}`
        : `/discussions/${r.topic_id}/comments/${r.comment_id}`,
    })),
    total,
    page,
    pageSize: FORUM_SEARCH_PAGE_SIZE,
  };
}

const topicActivityOrder = "t.last_activity_at DESC,t.id DESC";

export async function homeTopics(ctx: ForumRuntime, viewerId?: number): Promise<HomeForumTopic[]> {
  // Pick the small set of topics before looking up display names and tags.
  const query = (saged: 0 | 1, limit: number) => ctx.db.prepare(`SELECT t.id,t.title,t.reply_count AS replies,
    CASE WHEN u.status='deleted' THEN '账户已注销' ELSE u.display_name END AS authorName,
    (SELECT g.name FROM forum_topic_tags x JOIN forum_tags g ON g.id=x.tag_id
     WHERE x.topic_id=t.id AND g.status<>'hidden' ORDER BY x.position LIMIT 1) AS tagName
    FROM (
      SELECT t.id,t.title,t.reply_count,t.user_id,t.last_activity_at
      FROM forum_public_topics t WHERE t.saged=${saged}${viewerId === undefined ? "" : ` AND NOT ${hiddenPostAuthorSql("t.user_id")}`}
      ORDER BY ${topicActivityOrder} LIMIT ${limit}
    ) t JOIN users u ON u.id=t.user_id
    ORDER BY ${topicActivityOrder}`)
    .bind(...(viewerId === undefined ? [] : [viewerId]))
    .all<HomeForumTopic>();
  const limit = 5;
  const { results } = await query(0, limit);
  if (results.length === limit) return results;
  const tail = await query(1, limit - results.length);
  return [...results, ...tail.results];
}

export async function publicTopicList(
  ctx: ForumRuntime,
  input: { tags: number[]; featured: boolean; page: number },
) {
  if (input.tags.length > 5) throw new HttpError(400, "最多选择 5 个 TAG。");
  const normalOrder = input.featured ? "t.featured_at DESC,t.id DESC" : topicActivityOrder;
  const source = `FROM forum_public_topics t WHERE
    ${input.featured ? "t.featured_at IS NOT NULL" : "1"}
    AND (SELECT COUNT(*) FROM forum_topic_tags x JOIN forum_tags g ON g.id=x.tag_id WHERE x.topic_id=t.id AND g.status<>'hidden' AND x.tag_id IN(SELECT value FROM json_each(?)))=?`;
  const bindings = [JSON.stringify(input.tags), input.tags.length];
  // Only effective pins are extra on page one. SAGE topics count toward pagination.
  const { total, normal } = (await ctx.db
    .prepare(`SELECT COUNT(*) AS total,COUNT(*) FILTER (WHERE t.saged=0) AS normal
      ${source} AND (t.pinned_at IS NULL OR t.saged=1)`)
    .bind(...bindings)
    .first<{ total: number; normal: number }>())!;
  const page = Math.min(
    forumPage(input.page),
    Math.max(1, Math.ceil(total / FORUM_PAGE_SIZE)),
  );
  const offset = (page - 1) * FORUM_PAGE_SIZE;
  const normalLimit = Math.min(FORUM_PAGE_SIZE, Math.max(0, normal - offset));
  const sageLimit = Math.min(FORUM_PAGE_SIZE - normalLimit, total - offset - normalLimit);
  const idQueries: D1PreparedStatement[] = [];
  if (normalLimit)
    idQueries.push(ctx.db.prepare(
      `SELECT t.id ${source} AND t.saged=0 AND t.pinned_at IS NULL
       ORDER BY ${normalOrder} LIMIT ? OFFSET ?`,
    ).bind(...bindings, normalLimit, offset));
  if (sageLimit)
    idQueries.push(ctx.db.prepare(
      `SELECT t.id ${source} AND t.saged=1
       ORDER BY ${topicActivityOrder} LIMIT ? OFFSET ?`,
    ).bind(...bindings, sageLimit, Math.max(0, offset - normal)));
  const [first, second] = idQueries;
  const rows = second
    ? await ctx.db.batch<{ id: number }>(idQueries)
    : first
      ? [await first.all<{ id: number }>()]
      : [];
  const pinned = page === 1
    ? await ctx.db.prepare(
        `SELECT t.id ${source} AND t.saged=0 AND t.pinned_at IS NOT NULL ORDER BY t.pinned_at DESC,t.id DESC`,
      ).bind(...bindings).all<{ id: number }>()
    : { results: [] };
  const ids = [...new Set([pinned, ...rows].flatMap(({ results }) => results.map((row) => row.id)))];
  const { topicSql } = await import("./queries");
  const topics = ids.length
    ? await ctx.db
        .prepare(
          `${topicSql} JOIN json_each(?) list_order ON list_order.value=t.id
           WHERE EXISTS(SELECT 1 FROM forum_public_topics visible WHERE visible.id=t.id)
           ORDER BY list_order.key`,
        )
        .bind(JSON.stringify(ids))
        .all<import("./queries").TopicRow>()
    : { results: [] };
  const tags = await topicTags(ctx, ids);
  return {
    items: topics.results.map((row) => {
      const topic = mapTopic(row, null, tags.get(row.id) ?? []);
      return publicTopicDto({ ...topic, pinned: topic.pinned && !topic.saged });
    }),
    total,
    page,
    pageSize: FORUM_PAGE_SIZE,
  };
}

export async function publicTagList(
  ctx: ForumRuntime,
  query: string,
  after: string | null,
  selectable: boolean,
) {
  if (query.length > 64) throw new HttpError(400, "TAG 搜索词过长。");
  const rows = await ctx.db
    .prepare(
      `SELECT id,name,status AS state,revision,0 AS count FROM forum_tags WHERE status ${selectable ? "='active'" : "<>'hidden'"}
    AND id>? AND instr(name_key,?)>0 ORDER BY id LIMIT 101`,
    )
    .bind(
      after ? cursorId(after) : 0,
      query.normalize("NFKC").toLowerCase().trim(),
    )
    .all<import("@/lib/forum").ForumTag>();
  const tags = rows.results.slice(0, 100);
  return {
    tags,
    nextCursor: rows.results.length > 100 ? String(tags.at(-1)!.id) : null,
  };
}
