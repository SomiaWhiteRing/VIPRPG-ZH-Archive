import { CommentTargetImage } from "@/app/components/profile/comment-target-image";
import { CommentHistoryLink } from "@/app/components/comments/history-link";
import { UserContentText } from "@/app/components/ui/user-content-text";
import { commentTargetHref } from "@/lib/comment-target";
import type { UserCommentSummary } from "@/lib/dto/db/work-community";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages } from "@/lib/i18n/react";

export function RecentCommentList({
  items,
}: {
  items: UserCommentSummary[];
}) {
  const t = useMessages();
  return (
    <ul className="divide-y divide-border border-t border-border">
      {items.map((comment, index) => (
        <li
          className={`items-start gap-3 py-3 ${index >= 2 ? "hidden sm:flex" : "flex"}`}
          key={comment.id}
        >
          <CommentTargetImage comment={comment} />
          <div className="min-w-0 flex-1 wrap-anywhere">
            <Link
              className="font-semibold"
              to={`${commentTargetHref(comment.target)}#comment-${comment.id}`}
            >
              {comment.targetTitle}
            </Link>
            {comment.editedAt || comment.status === "hidden" ? <CommentHistoryLink id={comment.id} /> : null}
            <p className="mt-1 line-clamp-2 text-[15px] text-muted">
              <UserContentText text={comment.body} />{comment.imageCount > 0 ? ` ${t("publicProfile.imageCount", { count: comment.imageCount })}` : ""}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
