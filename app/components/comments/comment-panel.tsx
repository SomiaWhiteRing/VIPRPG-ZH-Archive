import { useMessages } from "@/lib/i18n/react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { ApiResponseError, requestJson, requestOk } from "@/lib/ui/api-response";
import { scrollElementIntoView } from "@/lib/ui/scroll.js";



import { UserContentText } from "@/app/components/ui/user-content-text";
import { usePushReply } from "@/app/components/use-push-reply";
import { useIsPostAuthorHidden } from "@/app/components/use-is-post-author-hidden";
import { useInboxAutoRead } from "@/app/inbox/use-auto-read";
import { useConfirm } from "@/app/components/ui/confirm-provider";
import { Timestamp } from "@/app/components/ui/timestamp";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { NestedReply, nestedRepliesClassName } from "./nested-reply";
import { CommentReplyEditor } from "./reply-editor";
import { CommentComposer } from "./composer";
import { CommentImages } from "./images";
import { CommentHistoryLink } from "./history-link";
import { FaceEmojiView } from "@/app/components/emojis/face-emoji";

import type { CommentTarget } from "@/app/.server/db/work-community";
import type { loader as rootLoader } from "@/app/root";
import { Button } from "@/app/components/ui/button";
import { useToast } from "@/app/components/ui/toast";
import { EmptyState } from "@/app/components/ui/empty-state";
import { UserAvatar } from "@/app/components/ui/user-avatar";
import { COMMENT_REPLY_PREVIEW_SIZE } from "@/lib/comment-pagination";
import type { CommentBodySegment, CommentDto, RootCommentPage, CommentReplyPage } from "@/lib/dto/db/work-community";
import { MessageCircle, Pencil, ThumbsUp, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useRouteLoaderData } from "react-router";

type Props = {
  target: CommentTarget;
  placeholder?: string;
  onChanged?: () => void;
  canPin?: boolean;
  currentUserId: number | null;
  inactive?: boolean;
  initialComments: CommentDto[];
  initialTotal: number;
};

export function CommentPanel(props: Props) {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  return (
    <CommentPanelContent
      key={`${props.target.kind}:${props.target.id}:${props.currentUserId}`}
      {...props}
      hideDeletedContent={root?.session?.preferences.hideDeletedContent ?? false}
    />
  );
}

function CommentPanelContent({
  target,
  canPin = false,
  placeholder,
  currentUserId,
  initialComments,
  initialTotal,
  inactive = false,
  hideDeletedContent,
  onChanged,
}: Props & { hideDeletedContent: boolean }) {
  const t = useMessages();
  const endpoint = commentEndpoint(target);
  const isPostAuthorHidden = useIsPostAuthorHidden();
  const [comments, setComments] = useState(initialComments);
  const [total, setTotal] = useState(initialTotal);
  const [pageSize, setPageSize] = useState(20);
  const [page, setPage] = useState(1);
  const panelRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const [newReplies, setNewReplies] = useState<Record<number, CommentDto>>({});
  const [commentUpdates, setCommentUpdates] = useState<
    Record<number, Partial<CommentDto>>
  >({});
  const pendingLikes = useRef(new Set<number>());
  const pushReply = usePushReply();
  const location = useLocation();
  const addressedInbox = pushReply.value ?? new URLSearchParams(location.search).get("inbox");
  const [notificationReply, setNotificationReply] = useState<{ itemId: number; root: CommentDto; reply: CommentDto; open: boolean } | null>(null);
  useEffect(() => {
    if (!currentUserId || !addressedInbox || !/^[1-9]\d*$/.test(addressedInbox)) return;
    let cancelled = false;
    void requestJson<{ itemId: number; root: CommentDto; reply: CommentDto }>(`/api/push/inbox/${addressedInbox}/comment`).then(result => {
      if (!cancelled && result.root.target.kind === target.kind && result.root.target.id === target.id) setNotificationReply({ ...result, open: !!pushReply.value });
    }).catch(() => { /* Keep the normal page usable when the addressed content is no longer available. */ });
    return () => { cancelled = true; };
  }, [currentUserId, addressedInbox, pushReply.value, pushReply.key, target.kind, target.id]);

  const [previouslyInactive, setPreviouslyInactive] = useState(inactive);
  if (previouslyInactive !== inactive) {
    setPreviouslyInactive(inactive);
    if (!inactive) {
      setPage(1);
      setComments(initialComments);
      setTotal(initialTotal);
      setNewReplies({});
      setCommentUpdates({});
    }
  }

  async function toggleLike(comment: CommentDto) {
    if (
      !currentUserId ||
      busy ||
      comment.status !== "published" ||
      pendingLikes.current.has(comment.id)
    )
      return;
    pendingLikes.current.add(comment.id);
    const nextLiked = !comment.likedByMe;
    setCommentUpdates((current) => ({
      ...current,
      [comment.id]: {
        ...current[comment.id],
        likedByMe: nextLiked,
        likeCount: Math.max(0, comment.likeCount + (nextLiked ? 1 : -1)),
      },
    }));
    try {
      await requestOk(`/api/comments/${comment.id}/like`, {
        method: nextLiked ? "PUT" : "DELETE",
        credentials: "same-origin",
      });

    } catch {
      setCommentUpdates((current) => ({
        ...current,
        [comment.id]: {
          ...current[comment.id],
          likedByMe: comment.likedByMe,
          likeCount: comment.likeCount,
        },
      }));
      toast.error(t("comment.likeFailed"));
    } finally {
      pendingLikes.current.delete(comment.id);
    }
  }

  async function removeComment(comment: CommentDto): Promise<boolean> {
    if (
      !currentUserId ||
      comment.author?.id !== currentUserId
    )
      return false;
    return confirm(t("comment.confirmDelete", { kind: comment.rootCommentId ? "reply" : "comment", images: comment.images.length ? "yes" : "no" }), {
      title: t("comment.deleteTitle"), confirmLabel: t("comment.delete"), destructive: true,
      action: async () => {
        await requestOk(`/api/comments/${comment.id}`, {
          method: "DELETE",
          credentials: "same-origin",
        });

        onChanged?.();
        setCommentUpdates((current) => ({
          ...current,
          [comment.id]: {
            ...current[comment.id],
            status: "deleted",
            author: null,
            replyTo: null,
            body: [],
            bodySource: null,
            images: [],
            pinned: false,
            editedAt: null,
            likeCount: 0,
            likedByMe: false,
          },
        }));
      },
    });
  }

  async function togglePin(comment: CommentDto) {
    if (busy) return;
    setBusy(true);
    try {
      await requestJson(`/api/comments/${comment.id}`, {
        method: "PATCH", credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: !comment.pinned }),
      });

      const result = await requestJson(`${endpoint}?page=1`, { credentials: "same-origin" }) as RootCommentPage;

      setComments(result.items);
      setTotal(result.total);
      setPageSize(result.pageSize);
      setPage(result.page);
      toast.success(comment.pinned ? t("comment.unpinned") : t("comment.pinnedDone"));
    } catch (error) {
      toast.error(error instanceof ApiResponseError ? error : t("comment.pinFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function loadPage(nextPage: number) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await requestJson(`${endpoint}?page=${nextPage}`,
        { credentials: "same-origin" }) as RootCommentPage;
      setComments(result.items);
      setTotal(result.total);
      setPageSize(result.pageSize);
      setPage(result.page);
      if (result.page !== page && panelRef.current) scrollElementIntoView(panelRef.current, { block: "start" });
    } catch (error) {
      toast.error(error instanceof ApiResponseError ? error : t("comment.loadFailed"));
    } finally {
      setBusy(false);
    }
  }

  function replyCreated(rootId: number, reply: CommentDto) {
    onChanged?.();
    setComments((current) => current.map((comment) =>
      comment.id === rootId
        ? { ...comment, replyCount: (comment.replyCount ?? 0) + 1 }
        : comment,
    ));
    setNewReplies((current) => ({ ...current, [rootId]: reply }));
  }
  const hasPinnedComment = comments.some((comment) => {
    const current = { ...comment, ...commentUpdates[comment.id] };
    return current.status === "published" && current.pinned;
  });
  const displayedComments = notificationReply && !comments.some(comment => comment.id === notificationReply.root.id)
    ? [notificationReply.root, ...comments] : comments;
  const visibleComments = displayedComments.filter((comment) =>
    (!hideDeletedContent || (commentUpdates[comment.id]?.status ?? comment.status) !== "deleted") &&
    (!isPostAuthorHidden(comment.author?.id) || !!comment.replyCount || notificationReply?.root.id === comment.id),
  );

  return (
    <div className="@container/comments grid scroll-mt-24 gap-4" id="comments" ref={panelRef}>
      {currentUserId ? (
        <CommentComposer endpoint={endpoint} target={target} placeholder={placeholder ?? t("comment.placeholder")}
          onCreated={() => {
            // The server clamps the requested page to the current last page for ascending lists.
            void loadPage(target.kind === "work" || target.kind === "catalog" ? 1 : Number.MAX_SAFE_INTEGER);
            onChanged?.();
          }} />
      ) : (
        <p className="text-sm text-muted">{t("comment.login")}</p>
      )}

      <div className="grid">
        {visibleComments.length ? (
          visibleComments.map((comment) => (
            <CommentCard
              comment={comment}
              notificationReply={notificationReply?.root.id === comment.id ? notificationReply.reply : null}
              notificationItemId={notificationReply?.root.id === comment.id ? notificationReply.itemId : undefined}
              openNotificationReply={notificationReply?.root.id === comment.id && notificationReply.open}
              pinControl={canPin && (comment.pinned || !hasPinnedComment) ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void togglePin(comment)}>{comment.pinned ? t("comment.unpin") : t("comment.pin")}</Button> : null}
              commentUpdates={commentUpdates}
              currentUserId={currentUserId}
              hideDeletedContent={hideDeletedContent}
              newReply={newReplies[comment.id] ?? null}
              key={comment.id}
              onDelete={removeComment}
              onLike={toggleLike}
              endpoint={endpoint}
              onReplyCreated={replyCreated}
              onUpdated={(updated) => setCommentUpdates((current) => ({
                ...current,
                [updated.id]: {
                  ...current[updated.id],
                  body: updated.body, bodySource: updated.bodySource, images: updated.images,
                  editedAt: updated.editedAt, updatedAt: updated.updatedAt,
                },
              }))}
            />
          ))
        ) : (
          <EmptyState title={comments.length ? t("comment.hidden") : t("comment.empty")} variant="plain" />
        )}
      </div>
      <PaginationLinks ariaLabel={t("comment.pagination")} page={page} pageSize={pageSize} total={total}
        disabled={busy} onPageChange={nextPage => void loadPage(nextPage)} />
    </div>
  );
}

function commentEndpoint(target: CommentTarget): string {
  const paths = { work: "works", creator: "creators", character: "characters", catalog: "catalogs" };
  return `/api/${paths[target.kind]}/${target.id}/comments`;
}

function CommentCard({
  comment,
  notificationReply: linkedReply,
  notificationItemId,
  openNotificationReply,
  pinControl,
  commentUpdates,
  currentUserId,
  newReply,
  hideDeletedContent,
  endpoint,
  onReplyCreated,
  onLike,
  onDelete,
  onUpdated,
}: {
  comment: CommentDto;
  notificationReply: CommentDto | null;
  notificationItemId?: number;
  openNotificationReply: boolean;
  pinControl: React.ReactNode;
  commentUpdates: Record<number, Partial<CommentDto>>;
  currentUserId: number | null;
  hideDeletedContent: boolean;
  newReply: CommentDto | null;
  endpoint: string;
  onReplyCreated: (rootId: number, reply: CommentDto) => void;
  onLike: (comment: CommentDto) => void;
  onDelete: (comment: CommentDto) => Promise<boolean>;
  onUpdated: (comment: CommentDto) => void;
}) {
  const t = useMessages();
  const isPostAuthorHidden = useIsPostAuthorHidden();
  const hideRoot = isPostAuthorHidden(comment.author?.id);
  const notificationReply = isPostAuthorHidden(linkedReply?.author?.id) ? null : linkedReply;
  const [replyTarget, setReplyTarget] = useState<CommentDto | null>(null);
  const [replyBusy, setReplyBusy] = useState(false);
  const [editTarget, setEditTarget] = useState<CommentDto | null>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const handledNotificationReply = useRef<number | null>(null);
  const notificationReadTarget = useRef<HTMLElement | null>(null);
  useEffect(() => {
    notificationReadTarget.current = notificationReply ? document.getElementById(`comment-${notificationReply.id}`) : null;
  }, [notificationReply]);
  useInboxAutoRead({ id: notificationItemId ?? 0, readAt: notificationItemId ? null : "", canApprove: false, canReject: false }, notificationReadTarget);
  useEffect(() => {
    if (!openNotificationReply || !notificationReply || handledNotificationReply.current === notificationReply.id || !currentUserId || editTarget || replyBusy) return;
    handledNotificationReply.current = notificationReply.id;
    if (!replyTarget) setReplyTarget(notificationReply);
    requestAnimationFrame(() => document.getElementById(`comment-reply-input-${comment.id}`)?.focus());
  }, [openNotificationReply, notificationReply, currentUserId, editTarget, replyBusy, replyTarget, comment.id]);
  function closeEdit() {
    setEditTarget(null);
    requestAnimationFrame(() => editTrigger.current?.focus());
  }
  function editControl(entry: CommentDto, className = "text-xs text-muted") {
    if (entry.status !== "published" || entry.author?.id !== currentUserId || entry.bodySource == null) return null;
    return <Button type="button" size="sm" variant="ghost" className={className}
      disabled={!!editTarget || !!replyTarget || loading} onClick={(event) => {
        editTrigger.current = event.currentTarget;
        setEditTarget(entry);
      }}><Pencil aria-hidden />{t("core.action.edit")}</Button>;
  }
  function editEditor(entry: CommentDto) {
    if (editTarget?.id !== entry.id) return null;
    return <div className="mt-3 grid min-w-0 gap-2" role="group" aria-label={entry.rootCommentId ? t("comment.editReply") : t("comment.editComment")}>
      <CommentComposer key={editTarget.id} endpoint={`/api/comments/${editTarget.id}`} target={editTarget.target}
        editing={editTarget} inputId={`comment-edit-input-${editTarget.id}`} onCancel={closeEdit}
        onCreated={(updated) => { onUpdated(updated); closeEdit(); }} />
    </div>;
  }
  function startReply(target: CommentDto) {
    if (!replyBusy && !editTarget && target.status === "published" && !target.rootDeleted) setReplyTarget(target);
  }
  const [replies, setReplies] = useState<CommentReplyPage | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [replyLoadFailed, setReplyLoadFailed] = useState(false);
  const [focusedReplyId, setFocusedReplyId] = useState<number | null>(null);
  const requestId = useRef(0);
  const lastRequest = useRef<{ page: number; commentId?: number }>({ page: 1 });

  const loadReplies = useCallback(
    async (page: number, commentId?: number) => {
      const id = ++requestId.current;
      lastRequest.current = { page, commentId };
      setLoading(true);
      setReplyLoadFailed(false);
      try {
        const params = new URLSearchParams({ page: String(page) });
        if (commentId) params.set("comment", String(commentId));

        const result = (await requestJson(`/api/comments/${comment.id}/replies?${params}`, { credentials: "same-origin" })) as CommentReplyPage & {
          ok?: boolean;
        };

        if (requestId.current !== id) return;
        setReplies(result);
        setExpanded(true);
        setFocusedReplyId(commentId ?? null);
      } catch {
        if (requestId.current === id) setReplyLoadFailed(true);
      } finally {
        if (requestId.current === id) setLoading(false);
      }
    },
    [comment.id],
  );

  useEffect(() => {
    if (newReply) void loadReplies(1, newReply.id);
    return () => {
      requestId.current += 1;
    };
  }, [newReply, loadReplies]);

  useEffect(() => {
    if (!focusedReplyId) return;
    const reply = document.getElementById(`comment-${focusedReplyId}`);
    reply?.focus({ preventScroll: true });
    if (reply) scrollElementIntoView(reply, { block: "nearest", inline: "nearest" });
  }, [focusedReplyId, replies]);

  const preview = replies?.preview ?? comment.replyPreview ?? [];
  const previewCount = preview.length + (notificationReply?.rootCommentId === comment.id && !preview.some(reply => reply.id === notificationReply.id) ? 1 : 0);
  const displayedReplies = expanded && replies ? replies.items : preview;
  const visibleReplies = (notificationReply?.rootCommentId === comment.id && !displayedReplies.some(reply => reply.id === notificationReply.id)
    ? [...displayedReplies, notificationReply] : displayedReplies)
    .filter((reply) => !isPostAuthorHidden(reply.author?.id) &&
      (!hideDeletedContent || (commentUpdates[reply.id]?.status ?? reply.status) !== "deleted"));
  const replyCount = replies?.total ?? comment.replyCount ?? 0;
  const currentComment = { ...comment, ...commentUpdates[comment.id] };

  return (
    <article
      className="grid grid-cols-[38px_minmax(0,1fr)] gap-3 border-t border-border py-3 first:border-t-0 first:pt-0 @max-[320px]/comments:grid-cols-[32px_minmax(0,1fr)] @max-[320px]/comments:gap-2"
      id={`comment-${comment.id}`}
    >
      {hideRoot || currentComment.status === "deleted" ? <div aria-hidden /> : currentComment.author ? (
        <Link
          aria-label={t("comment.profile", { name: currentComment.author.displayName })}
          to={`/users/${currentComment.author.id}`}
        >
          <UserAvatar
            userId={currentComment.author.id}
            avatarBlobSha256={currentComment.author.avatarBlobSha256}
            className="size-9.5"
            displayName={currentComment.author.displayName}
            size={38}
          />
        </Link>
      ) : (
        <UserAvatar
          className="size-9.5 opacity-60"
          displayName={t("comment.deletedUser")}
          size={38}
        />
      )}
      <div className="min-w-0">
        {hideRoot ? <span className="font-mono text-xs text-muted">{comment.floorNumber == null ? null : t("comment.floor", { floor: comment.floorNumber })}</span> : <>
          {currentComment.pinned ? <span className="text-xs font-bold text-primary">{t("comment.pinned")}</span> : null}
          <CommentLine comment={currentComment} />
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <CommentControls
              comment={currentComment}
              currentUserId={currentUserId}
              editing={!!editTarget}
              onDelete={async (entry) => {
                if (await onDelete(entry)) setReplyTarget(null);
              }}
              onLike={onLike}
              onReply={startReply}
            />
            {editControl(currentComment)}
            {currentComment.status === "published" ? pinControl : null}
          </div>
          {editEditor(currentComment)}
        </>}
        {visibleReplies.length > 0 || replyCount > COMMENT_REPLY_PREVIEW_SIZE || loading || replyLoadFailed || replyTarget ? (
          <section
            aria-label={comment.floorNumber == null ? t("comment.nestedReply") : t("comment.replies", { floor: comment.floorNumber })}
            aria-busy={loading}
            className={nestedRepliesClassName}
            id={`comment-replies-${comment.id}`}
          >
            {visibleReplies.map((entry) => {
              const reply = {
                ...entry,
                ...commentUpdates[entry.id],
                rootDeleted: currentComment.status === "deleted" || entry.rootDeleted,
              };
              return (
                <CommentNestedReply
                  key={reply.id}
                  comment={reply}
                  currentUserId={currentUserId}
                  editing={!!editTarget}
                  onDelete={async (reply) => {
                    if (await onDelete(reply)) {
                      if (replyTarget?.id === reply.id) setReplyTarget(null);
                      await loadReplies(replies?.page ?? 1);
                    }
                  }}
                  onLike={onLike}
                  onReply={startReply}
                  editControl={editControl(reply, "min-h-10 px-2")}
                  editor={editEditor(reply)}
                />
              );
            })}
            {expanded || replyCount > previewCount ? (
              <Button
                aria-controls={`comment-replies-${comment.id}`}
                aria-expanded={expanded}
                disabled={loading || !!editTarget}
                onClick={() => {
                  if (expanded) {
                    setExpanded(false);
                    setFocusedReplyId(null);
                    setReplyLoadFailed(false);
                  } else void loadReplies(replies?.page ?? 1);
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                {loading
                  ? t("comment.loading")
                  : expanded
                    ? t("comment.collapse")
                    : t("comment.expand", { count: replyCount - previewCount })}
              </Button>
            ) : null}
            {expanded && replies && replies.total > replies.pageSize ? (
              <PaginationLinks
                ariaLabel={comment.floorNumber == null ? t("pagination.label") : t("comment.repliesPagination", { floor: comment.floorNumber })}
                className="my-2"
                page={replies.page}
                pageSize={replies.pageSize}
                total={replies.total}
                disabled={loading || !!editTarget}
                onPageChange={(page) => void loadReplies(page)}
              />
            ) : null}
            {replyLoadFailed ? (
              <div
                className="flex flex-wrap items-center gap-2 text-sm text-muted"
                role="status"
              >
                {t("comment.loadRepliesFailed")}
                <Button
                  disabled={loading || !!editTarget}
                  onClick={() =>
                    void loadReplies(
                      lastRequest.current.page,
                      lastRequest.current.commentId,
                    )
                  }
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("core.action.retry")}
                </Button>
              </div>
            ) : null}
            {replyTarget && currentUserId && currentComment.status === "published" ? (
              <CommentReplyEditor
                endpoint={endpoint}
                rootId={comment.id}
                target={replyTarget}
                unavailable={
                  commentUpdates[replyTarget.id]?.status === "deleted"
                }
                onBusyChange={setReplyBusy}
                onCancel={() => setReplyTarget(null)}
                onCreated={(reply) => {
                  onReplyCreated(comment.id, reply);
                  setReplyTarget(null);
                }}
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </article>
  );
}

function CommentNestedReply({
  comment,
  currentUserId,
  onReply,
  onLike,
  onDelete,
  editControl,
  editor,
  editing,
}: {
  comment: CommentDto;
  currentUserId: number | null;
  onReply: (comment: CommentDto) => void;
  onLike: (comment: CommentDto) => void;
  onDelete: (comment: CommentDto) => void;
  editControl: React.ReactNode;
  editor: React.ReactNode;
  editing: boolean;
}) {
  const t = useMessages();
  if (comment.status === "deleted") return (
    <NestedReply id={`comment-${comment.id}`} metadata={<Timestamp value={comment.createdAt} />} actions={<CommentHistoryLink id={comment.id} deleted />}>
      <span className="text-muted">{t("comment.deletedReply")}</span>
    </NestedReply>
  );
  return (
    <NestedReply
      id={`comment-${comment.id}`}
      metadata={<>
        <Timestamp value={comment.createdAt} />
        {comment.editedAt ? <><span>{t("comment.edited")}</span><CommentHistoryLink id={comment.id} /></> : null}
      </>}
      actions={<>
        {editControl}
        {currentUserId && !comment.rootDeleted ? (
          <Button className="min-h-10 px-2" size="sm" variant="ghost" type="button" disabled={editing} onClick={() => onReply(comment)}>
            {t("comment.reply")}
          </Button>
        ) : null}
        <Button
          className="min-h-10 px-2 disabled:opacity-100"
          size="sm" variant="ghost" type="button"
          disabled={!currentUserId}
          aria-pressed={comment.likedByMe}
          aria-label={t("comment.likeCount", { state: comment.likedByMe ? "unlike" : "like", count: comment.likeCount })}
          onClick={() => onLike(comment)}
        >
          <ThumbsUp aria-hidden fill={comment.likedByMe ? "currentColor" : "none"} className={comment.likedByMe ? "text-primary" : undefined} />
          <span className={comment.likedByMe ? "text-primary" : undefined}>{comment.likeCount}</span>
        </Button>
        {currentUserId === comment.author?.id ? (
          <Button className="min-h-10 px-2" size="sm" variant="ghost" type="button" disabled={editing} onClick={() => onDelete(comment)}>
            {t("comment.delete")}
          </Button>
        ) : null}
      </>}
    >
      {comment.author ? (
          <Link className="break-all text-primary hover:underline" to={`/users/${comment.author.id}`}>
            {comment.author.displayName}
          </Link>
        ) : t("comment.deletedUser")}
        {comment.replyTo ? <span className="text-muted"> {t("comment.replyTo", { name: comment.replyTo.displayName ?? t("comment.unavailableReply") })}</span> : null}
        {" "}<span className="whitespace-pre-wrap"><CommentBody body={comment.body} /></span>
        <CommentImages images={comment.images} />
        {editor}
    </NestedReply>
  );
}

function CommentLine({ comment }: { comment: CommentDto }) {
  const t = useMessages();
  if (comment.status === "deleted") return (
    <div>
      <div className="flex items-baseline gap-2.5 font-mono text-xs text-muted">
        <Timestamp value={comment.createdAt} />
        <span className="ml-auto">{comment.floorNumber == null ? null : t("comment.floor", { floor: comment.floorNumber })}</span>
      </div>
      <p className="m-0 mt-1 text-sm text-muted">{t("comment.deletedComment")}</p>
      <CommentHistoryLink id={comment.id} deleted />
    </div>
  );
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        {comment.author ? (
          <Link
            className="min-w-0 wrap-anywhere text-sm font-bold hover:underline"
            to={`/users/${comment.author.id}`}
          >
            {comment.author.displayName}
          </Link>
        ) : (
          <strong className="text-sm">{t("comment.deletedUser")}</strong>
        )}
        <span className="font-mono text-xs text-muted">
          <Timestamp value={comment.createdAt} />
        </span>
        {comment.editedAt ? (
          <><span className="font-mono text-xs text-muted">{t("comment.edited")}</span><CommentHistoryLink id={comment.id} /></>
        ) : null}
        <span className="ml-auto font-mono text-xs text-muted">
          {comment.floorNumber == null ? null : t("comment.floor", { floor: comment.floorNumber })}
        </span>
      </div>
      <p className="m-0 mt-1 text-[15px] leading-[1.7] wrap-anywhere whitespace-pre-wrap">
        {comment.replyTo ? (
          <span className="text-muted">
            {t("comment.replyTo", { name: comment.replyTo.displayName ? `@${comment.replyTo.displayName}` : t("comment.unavailableReply") })}
          </span>
        ) : null}
        <CommentBody body={comment.body} />
      </p>
      {comment.status === "published" ? <CommentImages images={comment.images} /> : null}
    </div>
  );
}

function CommentBody({ body }: { body: CommentBodySegment[] }) {
  return body.map((segment, index) =>
    segment.type === "text" ? (
      <UserContentText key={index} text={segment.text} />
    ) : (
      <FaceEmojiView emoji={segment.emoji} key={index} />
    ),
  );
}

function CommentControls({
  comment,
  currentUserId,
  onReply,
  onLike,
  onDelete,
  editing,
}: {
  comment: CommentDto;
  currentUserId: number | null;
  onReply: (comment: CommentDto) => void;
  onLike: (comment: CommentDto) => void;
  onDelete: (comment: CommentDto) => void;
  editing: boolean;
}) {
  const t = useMessages();
  if (comment.status === "deleted") return null;
  return (
    <>
      {currentUserId ? (
        <Button
          className="text-xs text-muted"
          onClick={() => onReply(comment)}
          disabled={editing}
          size="sm"
          type="button"
          variant="ghost"
        >
          <MessageCircle aria-hidden />
          {t("comment.reply")}
        </Button>
      ) : null}
      <Button
        aria-label={t("comment.likeCount", { state: comment.likedByMe ? "unlike" : "like", count: comment.likeCount })}
        aria-pressed={comment.likedByMe}
        className="text-xs text-muted disabled:opacity-100"
        disabled={!currentUserId}
        onClick={() => onLike(comment)}
        size="sm"
        type="button"
        variant="ghost"
      >
        <ThumbsUp aria-hidden fill={comment.likedByMe ? "currentColor" : "none"} />
        {comment.likeCount}
      </Button>
      {currentUserId === comment.author?.id ? (
        <Button
          className="text-xs text-muted"
          onClick={() => onDelete(comment)}
          disabled={editing}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Trash2 aria-hidden />
          {t("comment.delete")}
        </Button>
      ) : null}
    </>
  );
}
