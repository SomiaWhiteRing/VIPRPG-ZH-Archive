import {
  FORUM_COMMENT_PAGE_SIZE,
  FORUM_POST_PAGE_SIZE,
  forumHistoryHref,
  forumHref,
} from "@/lib/forum";
import { hasPermission } from "@/lib/authz/permissions";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { unavailable } from "./queries";
import type { ForumRuntime } from "./runtime";

// Both permanent links and older ?floor=…&comment=… links can outlive
// publication. Resolve the exact target within the original topic.
export async function unavailableForumHistory(
  ctx: ForumRuntime,
  user: ArchiveUser | null,
  topicId: number,
  { commentId, postNumber = 1 }: { commentId?: number; postNumber?: number },
) {
  if (!hasPermission(user, "forum.content.moderate_any")) return null;
  if (commentId) {
    const comment = await ctx.db.prepare(`SELECT c.id FROM forum_post_comments c JOIN forum_posts p ON p.id=c.post_id
      WHERE p.topic_id=? AND c.id=? AND NOT EXISTS(SELECT 1 FROM forum_public_comments WHERE id=c.id)`)
      .bind(topicId, commentId).first();
    return comment ? forumHistoryHref({ kind: "comment", id: commentId }) : null;
  }
  const post = await ctx.db.prepare(`SELECT p.id FROM forum_posts p WHERE p.topic_id=? AND p.post_number=?
    AND NOT EXISTS(SELECT 1 FROM forum_public_posts WHERE id=p.id)`)
    .bind(topicId, postNumber).first<{ id: number }>();
  if (!post) return null;
  return forumHistoryHref(postNumber === 1 ? { kind: "topic", id: topicId } : { kind: "post", id: post.id });
}

export async function forumAuthorPostPage(
  ctx: ForumRuntime,
  topicId: number,
  postNumber: number,
) {
  const row = await ctx.db
    .prepare(
      `SELECT COUNT(*) AS position,MAX(post_number=?) AS matched FROM forum_posts
      WHERE topic_id=? AND user_id=(SELECT user_id FROM forum_topics WHERE id=?) AND post_number<=?`,
    )
    .bind(postNumber, topicId, topicId, postNumber)
    .first<{ position: number; matched: number | null }>();
  return row?.matched
    ? Math.ceil(row.position / FORUM_POST_PAGE_SIZE)
    : null;
}

export async function forumLocation(
  ctx: ForumRuntime,
  topicId: number,
  target: { commentId?: number; postNumber?: number },
  onlyAuthor = false,
) {
  const row = target.commentId
    ? await ctx.db
        .prepare(
          `SELECT c.id,c.post_id,c.post_number,c.comment_number FROM forum_public_comments c WHERE c.id=? AND c.topic_id=?`,
        )
        .bind(target.commentId, topicId)
        .first<{
          id: number;
          post_id: number;
          post_number: number;
          comment_number: number;
        }>()
    : await ctx.db
        .prepare(
          `SELECT id,id AS post_id,post_number,0 AS comment_number FROM forum_public_posts WHERE topic_id=? AND post_number=?`,
        )
        .bind(topicId, target.postNumber ?? 1)
        .first<{
          id: number;
          post_id: number;
          post_number: number;
          comment_number: number;
        }>();
  if (!row) unavailable();
  const authorPage = onlyAuthor
    ? await forumAuthorPostPage(ctx, topicId, row.post_number)
    : null;
  const page = authorPage ?? Math.ceil(row.post_number / FORUM_POST_PAGE_SIZE);
  const commentPage = target.commentId
    ? Math.ceil(row.comment_number / FORUM_COMMENT_PAGE_SIZE)
    : 1;
  return {
    topicId,
    page,
    commentPage,
    postId: row.post_id,
    postNumber: row.post_number,
    href:
      forumHref(`/discussions/${topicId}`, {
        page,
        onlyAuthor: authorPage ? "1" : null,
        floor: target.commentId ? row.post_number : null,
        commentPage: target.commentId ? commentPage : null,
        comment: target.commentId,
      }) +
      (target.commentId ? `#comment-${row.id}` : `#post-${row.post_number}`),
  };
}
