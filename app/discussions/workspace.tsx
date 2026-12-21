import { SharedSection } from "@/app/documents/section";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages, useNavigationLocale, useUiLocale } from "@/lib/i18n/react";
import { UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { useDocumentNavigationGuard } from "@/app/components/ui/use-navigation-guard";
import { ApiResponseError } from "@/lib/ui/api-response";
import { Timestamp } from "@/app/components/ui/timestamp";
import { NestedReply, nestedRepliesClassName } from "@/app/components/comments/nested-reply";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { useToast } from "@/app/components/ui/toast";
import { BackLink } from "@/app/components/ui/back-link";
import { Button } from "@/app/components/ui/button";
import { ClientOnly } from "@/app/components/ui/client-only";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { UserAvatar } from "@/app/components/ui/user-avatar";
import { useIsPostAuthorHidden } from "@/app/components/use-is-post-author-hidden";
import type { FaceEmoji } from "@/lib/dto/db/work-community";
import type { loader as rootLoader } from "@/app/root";
import { type ForumContent, type ForumDetail, type ForumFloor, type ForumPage, type ForumTag, type ForumTarget, type ForumTopic, type ForumViewer, FORUM_PREVIEW_SIZE, forumHref, forumTargetHref } from "@/lib/forum";

import type { PublicForumContent } from "@/lib/forum-public";
import { interactiveContent } from "@/lib/forum-state";
import { cn } from "@/lib/ui/cn";
import { MessageSquare, ThumbsUp, UserRound } from "lucide-react";
import { Fragment, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useLocation, useNavigate, useNavigationType, useRevalidator, useRouteLoaderData } from "react-router";
import { type ForumDialogAction, type ForumMenuItem, ForumActionDialog, ForumMenu } from "./actions";
import { ForumHistoryDialog } from "./history";

import { type ForumDraft, draftSnapshot, draftValue, forumReplyLauncherClass } from "./draft";
import { deleteForumDraft, forumDraftKey, readForumDraft, restoreForumDraft, saveForumDraft } from "./draft-cache";

import { ForumImages, existingDraftImages, uploadDraftImages } from "./images";
import { ForumReplyBar } from "./reply-bar";
import { DiscussionTagLink, ForumAuthorName, ForumBody, PopularTagFilter, TopicStatus, TopicTags, forumRequest, readForumEditContent, referencedForumEmojis } from "./shared";
import { useDiscussionVisit } from "./visit";
let editorModule: Promise<{ default: typeof import("./editor").ForumEditor }> | undefined;
function preloadEditor() {
  editorModule ??= import("./editor")
    .then((module) => ({ default: module.ForumEditor }))
    .catch((error) => {
      editorModule = undefined;
      throw error;
    });
  return editorModule;
}
const ForumEditor = lazy(preloadEditor);

type Props = {
  viewer: ForumViewer;
  emojis: FaceEmoji[];
  initialDetail?: ForumDetail;
  topics?: ForumPage<ForumTopic & { views: number }>;
  selected?: ForumTag[];
  popular?: ForumTag[];
  featured?: boolean;
  filterError?: string;
  returnTo?: string;
  initialReply?: "topic" | number;
};
function normalizedLocation(href: string) {
  const url = new URL(href, "https://forum.invalid");
  url.searchParams.sort();
  return url.pathname + url.search + url.hash;
}
function createDraft(
  mode: ForumDraft["mode"],
  title: string,
  post?: ForumContent,
  reply?: ForumContent,
): ForumDraft {
  const draft: Omit<ForumDraft, "original"> = {
    editorId: crypto.randomUUID(),
    mode,
    postId: post?.postId,
    postNumber: post?.postNumber,
    replyToId: reply?.id,
    replyName: reply?.author?.name,
    title,
    body: "",
    images: [],
    tags: [],
    requestKey: crypto.randomUUID(),
  };
  return { ...draft, original: draftSnapshot(draft) };
}
export function DiscussionWorkspace({
  viewer,
  emojis,
  initialDetail,
  topics,
  selected = [],
  popular = [],
  featured = false,
  filterError,
  returnTo,
  initialReply,
}: Props) {
  const t = useMessages();
  const locale = useUiLocale();
  const navigationLocale = useNavigationLocale();
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const isPostAuthorHidden = useIsPostAuthorHidden();
  const hideDeletedContent = root?.session?.preferences.hideDeletedContent ?? false;
  const location = useLocation();
  const [selectedHistory, setSelectedHistory] = useState<ForumTarget | null>(null);
  const historyParams = new URLSearchParams(location.search);
  const historyKind = historyParams.get("historyKind"), historyId = Number(historyParams.get("historyId"));
  const linkedHistory: ForumTarget | null = (historyKind === "topic" || historyKind === "post" || historyKind === "comment") && Number.isSafeInteger(historyId) && historyId > 0
    ? { kind: historyKind, id: historyId } : null;
  const historyTarget = viewer?.moderate ? selectedHistory ?? linkedHistory : null;
  const toast = useToast();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const [currentEmojis, setCurrentEmojis] = useState(emojis);
  useEffect(() => {
    setCurrentEmojis(emojis);
  }, [emojis]);
  const [pending, startTransition] = useTransition();
  useDiscussionVisit(initialDetail?.topic.id);
  const [detail, setDetail] = useState(initialDetail),
    [draft, setDraft] = useState<ForumDraft | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [requestError, setRequestError] = useState<ApiResponseError | null>(null);
  const dirty = !!draft && draftValue(draft) !== draftValue(draft.original);
  const hideTopic = isPostAuthorHidden(detail?.topic.author.id);
  const visiblePosts = detail?.posts.items.filter(post =>
    (!hideDeletedContent || post.state !== "deleted") &&
    (!isPostAuthorHidden(post.author?.id) || (post.commentsAvailable && post.comments.total > 0)),
  ) ?? [];
  const visibleTopics = topics?.items.filter(topic => !isPostAuthorHidden(topic.author.id)) ?? [];
  useDocumentNavigationGuard(dirty || busy);
  const [action, setAction] = useState<ForumDialogAction | null>(null),
    [unavailable, setUnavailable] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const pageRef = useRef<HTMLElement>(null);
  const bottomPaginationRef = useRef<HTMLDivElement>(null);
  const handledNavigation = useRef<string | null>(null);
  const localNavigation = useRef<{
    href: string;
    targetId: string | null;
  } | null>(null);
  const removalFocus = useRef<{ targetId: string | null } | null>(null);
  const [detailSource, setDetailSource] = useState(initialDetail);
  // Render new route data together with its URL, before any focus effect runs.
  if (detailSource !== initialDetail) {
    setDetailSource(initialDetail);
    setDetail(initialDetail);
    setUnavailable(false);
  }
  const [uploadProgress, setUploadProgress] = useState("");
  const [replyFocusRequest, setReplyFocusRequest] = useState(0);
  const userId = viewer?.id;
  const canUseForum = !!viewer?.use;
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !canUseForum) return;
    function receive(event: MessageEvent) {
      if (event.data?.type !== "viprpg-push-reply" || typeof event.data.url !== "string") return;
      const url = new URL(event.data.url);
      const reply = url.searchParams.get("reply");
      if (url.origin !== window.location.origin || url.pathname !== window.location.pathname
        || !/^\/discussions\/[1-9]\d*$/.test(url.pathname) || !(reply === "topic" || /^[1-9]\d*$/.test(reply ?? ""))) return;
      if (draft) setReplyFocusRequest(value => value + 1);
      else if (!busy) window.location.assign(url.href);
    }
    navigator.serviceWorker.addEventListener("message", receive);
    return () => navigator.serviceWorker.removeEventListener("message", receive);
  }, [canUseForum, draft, busy]);
  const listHref = forumHref("/discussions", {
    view: featured ? "featured" : null,
    tag: selected.map((tag) => tag.id),
    page: topics?.page,
  });
  const listReturn = detail ? returnTo : listHref;
  const navigateAccepted = navigate;
  const restoreSequence = useRef(0);
  const activeDraft = useRef<ForumDraft | null>(null);
  const cacheErrorShown = useRef(false);
  const draftFeedback = useRef({ toast, t });
  draftFeedback.current = { toast, t };
  const reportCacheError = useCallback(() => {
    if (cacheErrorShown.current) return;
    cacheErrorShown.current = true;
    draftFeedback.current.toast.error(draftFeedback.current.t("forum.draftStorage"));
  }, []);
  const topicId = initialDetail?.topic.id;
  useEffect(() => {
    if (userId === undefined) return;
    void preloadEditor().catch(() => undefined);
  }, [userId]);
  const restoreDraft = useCallback(
    async (next: ForumDraft, onlyCached = false, directed?: ForumDraft) => {
      if (userId === undefined) return;
      const sequence = ++restoreSequence.current;
      const cacheKey = forumDraftKey(userId, topicId, next);
      if (!onlyCached && activeDraft.current?.cacheKey === cacheKey) {
        setReplyFocusRequest(value => value + 1);
        return;
      }
      let saved: ForumDraft | null = null;
      try {
        saved = await readForumDraft(cacheKey);
      } catch {
        reportCacheError();
      }
      if (sequence !== restoreSequence.current) {
        return;
      }
      if (saved && draftValue(saved) === draftValue(saved.original)) {
        void deleteForumDraft(cacheKey).catch(reportCacheError);
        saved = null;
      }
      if (onlyCached && !saved) return;
      // Removing the addressee can move text to an empty parent slot. If the
      // parent has a draft of its own, restore it and keep both texts separate.
      if (directed && !saved && directed.body) {
        next = { ...next, body: directed.body, editorId: directed.editorId };
      }
      setDraft({
        ...(saved ? restoreForumDraft(saved) : next),
        replyToId: next.replyToId,
        replyName: next.replyName,
        cacheKey,
        collapsed: onlyCached,
      });
      setError("");
      setRequestError(null);
    },
    [userId, topicId, reportCacheError],
  );
  // Commit every edit without a debounce that could lose the last keystrokes
  // when the user follows a link or closes the editor immediately afterward.
  useLayoutEffect(() => {
    const previous = activeDraft.current;
    activeDraft.current = draft;
    if (!draft) return;
    const sameEditor = previous?.editorId === draft.editorId;
    if (dirty) {
      void saveForumDraft(draft, sameEditor ? previous.cacheKey : undefined).catch(reportCacheError);
    } else if (sameEditor && draft.cacheKey) {
      void deleteForumDraft(draft.cacheKey).catch(reportCacheError);
    }
  }, [draft, dirty, reportCacheError]);
  const initialDraftContext = useRef({ initialDetail, initialReply });
  useEffect(() => {
    const sequence = restoreSequence;
    setDraft(null);
    const { initialDetail: initial, initialReply: reply } =
      initialDraftContext.current;
    if (canUseForum && userId !== undefined && initial) {
      if (typeof reply === "number") {
        const post = initial.posts.items.find((item) => item.postNumber === reply);
        if (post?.capabilities.reply)
          void restoreDraft(createDraft("comment", initial.topic.title, post,
            initial.comment ? post.comments.items.find(comment => comment.id === initial.comment && comment.capabilities.reply) : undefined));
      } else if (initial.topic.capabilities.reply) {
        void restoreDraft(createDraft("post", initial.topic.title), !reply);
      }
    }
    return () => {
      sequence.current++;
    };
  }, [canUseForum, restoreDraft, userId]);
  useEffect(() => {
    const page = pageRef.current;
    if (!detail || !page || handledNavigation.current === location.key) return;
    const firstNavigation = handledNavigation.current === null;
    if (initialReply) {
      handledNavigation.current = location.key;
      const params = new URLSearchParams(location.search);
      params.delete("reply");
      const href =
        location.pathname + (params.size ? `?${params}` : "") + location.hash;
      // URL housekeeping must not steal focus from the lazy reply editor.
      localNavigation.current = { href: normalizedLocation(href), targetId: null };
      void navigateAccepted(href, { replace: true, preventScrollReset: true });
      return;
    }
    const href = normalizedLocation(
      location.pathname + location.search + location.hash,
    );
    const local =
      localNavigation.current?.href === href ? localNavigation.current : null;
    if (local && !local.targetId) {
      handledNavigation.current = location.key;
      localNavigation.current = null;
      return;
    }
    const targetId = local
      ? local.targetId
      : location.hash.slice(1) ||
        (detail.comment
          ? `comment-${detail.comment}`
          : detail.floor
            ? `post-${detail.floor}`
            : "");
    const element = targetId
      ? page.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`)
      : page.querySelector<HTMLElement>("[data-forum-post]");
    if (element) {
      handledNavigation.current = location.key;
      localNavigation.current = null;
      element.focus({ preventScroll: true });
      // Hash scrolling belongs to ScrollRestoration. Only query-based targets
      // need an explicit scroll; local comment pagination keeps its position.
      if (
        targetId &&
        !local &&
        !location.hash &&
        (firstNavigation || navigationType !== "POP")
      )
        element.scrollIntoView({
          block: "center",
          behavior: "instant",
        });
    }
  }, [detail, initialReply, location, navigateAccepted, navigationType]);
  useEffect(() => {
    const request = removalFocus.current;
    const page = pageRef.current;
    if (!request || !page) return;
    removalFocus.current = null;
    // Restore a useful focus only if the removed control left it on the body.
    if (document.activeElement !== document.body) return;
    const parent = request.targetId
      ? page.querySelector<HTMLElement>(`#${request.targetId}`)
      : null;
    (parent ?? page).focus({ preventScroll: true });
  }, [detail, unavailable]);
  async function refreshDetail(removed?: ForumTarget, hidden = false) {
    if (!detail) {
      startTransition(() => revalidator.revalidate());
      return;
    }
    try {
      const params = new URLSearchParams(location.search);
      if (removed) {
        const parent = detail.posts.items.find((post) =>
          removed.kind === "comment"
            ? [...post.comments.items, ...post.commentPreview].some((comment) => comment.id === removed.id)
            : post.id === removed.id,
        );
        removalFocus.current = { targetId: parent ? `post-${parent.postNumber}` : null };
        params.delete("comment");
        if (removed.kind !== "comment" && hidden) {
          params.delete("floor");
          params.delete("commentPage");
        }
        const href = location.pathname + (params.size ? `?${params}` : "");
        if (href !== location.pathname + location.search) {
          localNavigation.current = { href: normalizedLocation(href), targetId: null };
          await navigateAccepted(href, { replace: true, preventScrollReset: true });
          return;
        }
      }
      const result = await forumRequest<{
        detail: ForumDetail;
        emojis: FaceEmoji[];
      }>(
        forumHref("/api/discussions", {
          op: "detail",
          topicId: detail.topic.id,
          page: params.get("page"),
          onlyAuthor: params.get("onlyAuthor"),
          floor: params.get("floor"),
          commentPage: params.get("commentPage"),
          comment: params.get("comment"),
        }),
      );
      setCurrentEmojis(result.emojis);
      setDetail(result.detail);
    } catch (e) {
      if (e instanceof ApiResponseError && e.status === 404) {
        if (removed) removalFocus.current = { targetId: null };
        setUnavailable(true);
      } else toast.error(e instanceof Error ? e.message : t("forum.loadFailed"));
    }
  }
  async function switchDraft(next: ForumDraft | null) {
    if (busy) return;
    if (next) trigger.current = document.activeElement as HTMLElement;
    if (next) {
      await restoreDraft(next);
    }
    else {
      restoreSequence.current++;
      setDraft(null);
    }
    setError("");
    setRequestError(null);
    if (!next) trigger.current?.focus();
  }
  function newDraft(
    mode: ForumDraft["mode"],
    post?: ForumContent,
    reply?: ForumContent,
  ) {
    if (!canUseForum) return;
    void switchDraft(
      createDraft(
        mode,
        mode === "topic" ? "" : (detail?.topic.title ?? ""),
        post,
        reply,
      ),
    );
  }
  async function edit(content: ForumContent | ForumTarget) {
    if (busy) return;
    const sequence = ++restoreSequence.current;
    trigger.current = document.activeElement as HTMLElement;
    try {
      const target: ForumTarget =
        "postNumber" in content && content.kind === "post" && content.postNumber === 1
          ? { kind: "topic", id: content.topicId }
          : { kind: content.kind, id: content.id };
      const result = await readForumEditContent(target);
      if (sequence !== restoreSequence.current) return;
      const next: Omit<ForumDraft, "original"> = {
        editorId: crypto.randomUUID(),
        mode: target.kind,
        target,
        postId: "postId" in content ? content.postId : undefined,
        postNumber: "postNumber" in content ? content.postNumber : undefined,
        title: result.topic.title,
        body: result.body,
        images: existingDraftImages(result.images),
        tags: result.topic.tags.map((t) => t.name),
        requestKey: crypto.randomUUID(),
      };
      await restoreDraft({ ...next, original: draftSnapshot(next) });
      setError("");
      setRequestError(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("forum.readFailed"));
    }
  }
  async function submitDraft(editorId: string, content: Pick<ForumDraft, "body" | "images">) {
    const current = activeDraft.current;
    if (busy || !current || current.editorId !== editorId) return;
    restoreSequence.current++;
    const draft = { ...current, ...content };
    if (draftValue(draft) !== draftValue(current)) draft.requestKey = crypto.randomUUID();
    setDraft(draft);
    setBusy(true);
    setError("");
    setRequestError(null);
    try {
      const imageIds = await uploadDraftImages(
        draft.images,
        {
          mode: draft.mode,
          topicId: detail?.topic.id,
          targetId: draft.target?.id,
        },
        (images, progress) => {
          setDraft((current) => current?.editorId === editorId ? { ...current, images } : current);
          setUploadProgress(progress);
        },
        locale,
      );
      setUploadProgress("");
      const result = await forumRequest<{ href: string; topicId: number }>(
        forumHref("/api/discussions", {
          onlyAuthor: detail?.onlyAuthor ? "1" : null,
        }),
        {
          op: draft.target ? "edit" : "publish",
          kind: draft.mode,
          target: draft.target,
          topicId: detail?.topic.id,
          postId: draft.postId,
          replyToId: draft.replyToId,
          title: draft.title,
          body: draft.body,
          images: imageIds,
          imageOffsets: draft.images.map((image) => image.offset),
          tags: draft.tags,
          tagsChanged:
            JSON.stringify(draft.original.tags) !== JSON.stringify(draft.tags),
          requestKey: draft.requestKey,
        },
      );
      restoreSequence.current++;
      if (draft.cacheKey) {
        void deleteForumDraft(draft.cacheKey).catch(reportCacheError);
      }
      setDraft(null);
      toast.success(
        draft.target
          ? t("comment.saved")
          : draft.mode === "topic"
            ? t("forum.topicPosted")
            : t("forum.replyPosted"),
      );
      const destination = new URL(result.href, window.location.origin);
      if (listReturn && listReturn !== "/discussions")
        destination.searchParams.set("from", listReturn);
      if (navigationLocale && destination.origin === window.location.origin)
        destination.searchParams.set(UI_LOCALE_PARAM, navigationLocale);
      if (detail?.topic.id === result.topicId) {
        const href = destination.pathname + destination.search + destination.hash;
        if (destination.pathname + destination.search !== location.pathname + location.search) {
          await navigateAccepted(href, { preventScrollReset: true });
        } else {
          // An unchanged data URL needs only topic data, including for hash-only navigation.
          if (destination.hash === location.hash) handledNavigation.current = null;
          await refreshDetail();
          if (destination.hash !== location.hash)
            await navigateAccepted(href, { preventScrollReset: true });
        }
      } else {
        navigate(destination.pathname + destination.search + destination.hash);
      }
    } catch (e) {
      const message =
        e instanceof ApiResponseError && e.status === 0
          ? t("forum.connectionDraft")
          : e instanceof Error
            ? e.message
            : t("forum.postFailed");
      toast.error(message);
      if (e instanceof ApiResponseError && (e.status === 401 || e.status === 409))
        setError(message);
      if (e instanceof ApiResponseError) setRequestError(e);
    } finally {
      setBusy(false);
    }
  }
  async function openAction(next: ForumDialogAction) {
    if (busy) return;
    restoreSequence.current++;
    setDraft(null);
    setAction(next);
  }
  function menu(content: ForumContent) {
    if (!detail) return null;
    const target: ForumTarget =
      content.kind === "post" && content.postNumber === 1
        ? { kind: "topic", id: content.topicId }
        : { kind: content.kind, id: content.id };
    if (viewer?.moderate && content.state === "deleted") {
      return <Button size="sm" variant="ghost" type="button" onClick={() => setSelectedHistory(target)}>
        {t("forum.history.viewDeleted")}
      </Button>;
    }
    const base = {
      target,
      summary: `${detail.topic.title} (#${content.postNumber}${content.kind === "comment" ? ` ${t("forum.nestedSuffix")}` : ""})`,
      topicRevision: detail.topic.revision,
    };
    const items: ForumMenuItem[] = [];
    if (viewer?.moderate) items.push({ label: t("work.sidebar.history"), run: () => setSelectedHistory(target) });
    if (content.capabilities.edit)
      items.push({ label: t("core.action.edit"), run: () => void edit(content) });
    if (content.capabilities.delete)
      items.push({
        label: t("comment.delete"),
        danger: true,
        run: () => void openAction({ ...base, kind: "delete" }),
      });
    if (content.capabilities.report)
      items.push({
        label: t("forum.report"),
        run: () => void openAction({ ...base, kind: "report" }),
      });
    if (content.capabilities.moderate)
      items.push({
        label: content.state === "hidden" ? t("forum.restore") : t("forum.hide"),
        run: () =>
          void openAction({
            ...base,
            kind: "moderate",
            action: content.state === "hidden" ? "restore" : "hide",
          }),
      });
    return <ForumMenu items={items} />;
  }
  const topic = detail?.topic;
  const topicMenu: ForumMenuItem[] = topic
    ? [
        ...(viewer?.moderate ? [{ label: t("work.sidebar.history"), run: () => setSelectedHistory({ kind: "topic", id: topic.id }) }] : []),
        ...(topic.capabilities.edit
          ? [
              {
                label: t("forum.editTopic"),
                run: () => void edit({ kind: "topic", id: topic.id }),
              },
            ]
          : []),
        ...(topic.capabilities.report
          ? [
              {
                label: t("forum.requestReview"),
                run: () =>
                  void openAction({
                    kind: "report",
                    request: true,
                    target: { kind: "topic", id: topic.id },
                    summary: topic.title,
                    topicRevision: topic.revision,
                  }),
              },
            ]
          : []),
        ...(topic.capabilities.delete
          ? [
              {
                label: t("forum.deleteTopic"),
                danger: true,
                run: () =>
                  void openAction({
                    kind: "delete",
                    target: { kind: "topic", id: topic.id },
                    summary: topic.title,
                    topicRevision: topic.revision,
                  }),
              },
            ]
          : []),
        ...(topic.capabilities.moderate
          ? (
              [
                { label: topic.pinned ? t("comment.unpin") : t("comment.pin"), action: topic.pinned ? "unpin" : "pin" },
                { label: t("forum.hideTopic"), action: "hide" },
                {
                  label: topic.locked ? t("forum.unlock") : t("forum.lock"),
                  action: topic.locked ? "unlock" : "lock",
                },
              ] as const
            ).map((item) => ({
              label: item.label,
              run: () =>
                void openAction({
                  kind: "moderate",
                  target: { kind: "topic", id: topic.id },
                  summary: topic.title,
                  topicRevision: topic.revision,
                  action: item.action,
                }),
            }))
          : []),
        ...(topic.capabilities.sage
          ? [
              {
                label: topic.saged ? t("forum.unsage") : "SAGE",
                run: () =>
                  void openAction({
                    kind: "moderate",
                    target: { kind: "topic", id: topic.id },
                    summary: topic.title,
                    topicRevision: topic.revision,
                    action: topic.saged ? "unsage" : "sage",
                  }),
              },
            ]
          : []),
        ...(topic.capabilities.feature
          ? (
              [
                {
                  label: topic.featured ? t("forum.unfeature") : t("forum.feature"),
                  action: topic.featured ? "unfeature" : "feature",
                },
                { label: t("forum.editTags"), action: "tags" },
              ] as const
            ).map((item) => ({
              label: item.label,
              run: () =>
                void openAction({
                  kind: "moderate",
                  target: { kind: "topic", id: topic.id },
                  summary: topic.title,
                  topicRevision: topic.revision,
                  action: item.action,
                  tags: topic.tags.map((t) => t.name),
                }),
            }))
          : []),
      ]
    : [];
  // Let the router finish removing the reply parameter before the editor mounts
  // and takes focus through its own textarea/Tiptap lifecycle.
  const editor = draft && canUseForum && !initialReply ? (
    <ClientOnly
      fallback={
        draft.mode === "post" ? (
          <Button
            variant="ghost"
            className={forumReplyLauncherClass}
            type="button"
            disabled
            aria-busy="true"
          >
            {t("forum.openingReply")}
          </Button>
        ) : null
      }
    >
      <ForumEditor
        key={draft.editorId}
        draft={draft}
        focusRequest={replyFocusRequest}
        canInsertElements={viewer?.elements}
        onChange={(changes) => {
          const requestKey = crypto.randomUUID();
          setDraft(current => {
            if (current?.editorId !== draft.editorId) return current;
            const next = { ...current, ...changes };
            if (draftValue(next) !== draftValue(current)) next.requestKey = requestKey;
            return next;
          });
        }}
        onError={setError}
        onCancel={() => void switchDraft(null)}
        onCancelDirected={() => {
          const parent = detail?.posts.items.find(post => post.id === draft.postId);
          if (parent) void restoreDraft(createDraft("comment", draft.title, parent), false, draft);
        }}
        onSubmit={content => submitDraft(draft.editorId, content)}
        busy={busy}
        error={error}
        progress={uploadProgress}
        loginExpired={requestError?.status === 401}
        emojis={currentEmojis}
      />
    </ClientOnly>
  ) : null;
  const topicPagination = detail && detail.posts.total > detail.posts.pageSize ? (
    <PaginationLinks
      basePath={`/discussions/${detail.topic.id}`}
      page={detail.posts.page}
      pageSize={detail.posts.pageSize}
      total={detail.posts.total}
      params={{ from: returnTo, onlyAuthor: detail.onlyAuthor ? "1" : undefined }}
    />
  ) : null;
  const authorFilter = detail ? (
    <Button
      className={cn("min-h-10 px-2", detail.onlyAuthor && "text-primary")}
      size="sm"
      variant="ghost"
      type="button"
      aria-pressed={detail.onlyAuthor}
      disabled={busy || pending}
      onClick={() => {
        startTransition(() => navigate(
          forumHref(`/discussions/${detail.topic.id}`, {
            onlyAuthor: detail.onlyAuthor ? null : "1",
            from: returnTo,
          }),
        ));
      }}
    >
      <UserRound aria-hidden className="size-4" />
      {detail.onlyAuthor ? t("forum.allAuthors") : t("forum.onlyAuthor")}
    </Button>
  ) : null;
  const replyBar =
    detail && !unavailable && draft?.mode !== "topic" ? (
      <ForumReplyBar
        viewer={viewer}
        pagination={detail.posts.page === 1 ? topicPagination : null}
        bottomPaginationRef={bottomPaginationRef}
        onBottomOverscroll={
          viewer &&
          !draft &&
          !busy &&
          !detail.topic.locked &&
          detail.topic.capabilities.reply
            ? () => newDraft("post")
            : undefined
        }
      >
        {draft?.mode === "post" ? (
          editor
        ) : detail.topic.locked ? (
          <p className="py-2 text-sm text-muted">
            {t("forum.lockedReply")}
          </p>
        ) : viewer?.use ? (
          <Button
            variant="ghost"
            className={forumReplyLauncherClass}
            onClick={() => newDraft("post")}
            type="button"
            disabled={busy || !detail.topic.capabilities.reply}
          >
            {detail.topic.capabilities.reply
              ? t("forum.replyPlaceholder")
              : t("forum.cannotReply")}
          </Button>
        ) : viewer ? (
          <p className="py-2 text-sm text-muted">{t("forum.forumDenied")}</p>
        ) : (
          <Link
            className={forumReplyLauncherClass}
            to={`/login?next=${encodeURIComponent(
              forumHref(`/discussions/${detail.topic.id}`, {
                page: detail.posts.page,
                onlyAuthor: detail.onlyAuthor ? "1" : null,
                floor: detail.floor,
                commentPage: detail.posts.items.find(
                  (post) => post.postNumber === detail.floor,
                )?.comments.page,
                comment: detail.comment,
                from: returnTo,
                reply: "topic",
              }),
            )}`}
          >
            {t("forum.loginReply")}
          </Link>
        )}
      </ForumReplyBar>
    ) : null;
  async function listNavigate(nextFeatured: boolean, tags: ForumTag[]) {
    if (busy) return;
    restoreSequence.current++;
    setDraft(null);
    startTransition(() =>
      navigate(
        forumHref("/discussions", {
          view: nextFeatured ? "featured" : null,
          tag: tags.map((t) => t.id).sort((a, b) => a - b),
          [UI_LOCALE_PARAM]: navigationLocale,
        }),
      ),
    );
  }
  const Container = detail || unavailable ? "main" : PageContainer;
  return (
    <Container
      ref={pageRef}
      data-forum-page
      tabIndex={-1}
      className={
        detail || unavailable
          ? "mx-auto w-[min(1180px,calc(100vw-2rem))] pt-4 pb-[calc(1rem+var(--forum-reply-clearance,0px))]"
          : undefined
      }
    >
      {unavailable ? (
        <>
          <PageHeader compact title={t("forum.unavailable")} />
          <Link to={returnTo ?? "/discussions"}>{t("forum.back")}</Link>
        </>
      ) : detail ? (
        <>
          <BackLink
            className="mb-4"
            href={returnTo ?? "/discussions"}
            label={t("forum.back")}
            variant="text"
          />
          {!hideTopic && <div className="mb-2 text-sm leading-relaxed">
            <TopicTags tags={detail.topic.tags} />
          </div>}
          {!hideTopic && <header
            className="min-w-0 wrap-anywhere border-b border-border pb-4"
            data-slot="page-header"
          >
            <h1 className="m-0 font-display text-[clamp(24px,3vw,30px)] font-bold leading-[1.2]">
              {detail.topic.title}
            </h1>
            <div className="mt-1.5 flex items-center justify-between gap-4">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted">
                <span>{t("forum.by")}<ForumAuthorName author={detail.topic.author} /></span>
                <Timestamp value={detail.topic.createdAt} />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <TopicStatus topic={detail.topic} />
                <ForumMenu items={topicMenu} />
              </div>
            </div>
          </header>}
          {detail.posts.page > 1 ? topicPagination : null}
          <section aria-label={t("forum.postStream")}>
            {visiblePosts.map((post, index) => (
              <Fragment key={post.id}>
                <ForumFloorView
                  key={post.id}
                  post={post}
                  topic={detail.topic}
                  emojis={currentEmojis}
                  viewer={viewer}
                  hideDeletedContent={hideDeletedContent}
                  page={detail.posts.page}
                  onlyAuthor={detail.onlyAuthor}
                  authorFilter={post.postNumber === 1 ? authorFilter : null}
                  returnTo={returnTo}
                  onLocationChange={(href, replace, targetId) => {
                    if (navigationLocale) {
                      const destination = new URL(href, window.location.origin);
                      destination.searchParams.set(UI_LOCALE_PARAM, navigationLocale);
                      href = destination.pathname + destination.search + destination.hash;
                    }
                    localNavigation.current = {
                      href: normalizedLocation(href),
                      targetId: targetId ?? null,
                    };
                    void navigate(href, { replace, preventScrollReset: true });
                  }}
                  initialExpanded={detail.floor === post.postNumber}
                  menu={menu}
                  onReply={(parent, reply) =>
                    newDraft("comment", parent, reply)
                  }
                  editor={
                    draft?.mode === "comment" && draft.postId === post.id
                      ? editor
                      : null
                  }
                />
                {index === 0 ? replyBar : null}
              </Fragment>
            ))}
            {!visiblePosts.length ? replyBar : null}
          </section>
          <div ref={bottomPaginationRef} className="flow-root">
            {topicPagination}
          </div>
        </>
      ) : (
        <div className="min-w-0 lg:flex lg:gap-6">
          <aside className="hidden w-[192px] shrink-0 self-start lg:sticky lg:top-20 lg:block lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto">
            <h2 className="mb-4 font-bold">{t("core.nav.discussions")}</h2>
            <nav className="grid gap-2" aria-label={t("forum.nav")}>
              {[false, true].map((value) => (
                <Link
                  key={String(value)}
                  className={`rounded-md px-3 py-2 ${featured === value ? "bg-primary/10 font-bold text-primary" : ""}`}
                  aria-current={featured === value ? "page" : undefined}
                  to={forumHref("/discussions", {
                    view: value ? "featured" : null,
                    tag: selected.map((t) => t.id),
                  })}
                >
                  {value ? t("forum.featured") : t("forum.latest")}
                </Link>
              ))}
            </nav>
            <h3 className="mb-2 mt-6 text-sm font-bold">{t("forum.popularTags")}</h3>
            <PopularTagFilter
              popular={popular}
              selected={selected}
              hrefForTags={(tags) =>
                forumHref("/discussions", {
                  view: featured ? "featured" : null,
                  tag: tags.map((tag) => tag.id).sort((a, b) => a - b),
                })
              }
              onChange={(tags) => listNavigate(featured, tags)}
              disabled={pending}
            />
          </aside>
          <div className="min-w-0 flex-1">
            <span className="sr-only" role="status">
              {pending ? t("forum.updating") : ""}
            </span>
            <PageHeader
              compact
              title={t("core.nav.discussions")}
              actions={
                viewer?.use ? (
                  <Button type="button" onClick={() => newDraft("topic")}>
                    {t("forum.publish")}
                  </Button>
                ) : viewer ? null : (
                  <Link to="/login?next=%2Fdiscussions">{t("forum.loginToPost")}</Link>
                )
              }
            />
            <div className="my-3 flex flex-wrap items-center gap-2 lg:hidden">
              {[false, true].map((value) => (
                <Button
                  key={String(value)}
                  type="button"
                  variant={featured === value ? "default" : "ghost"}
                  disabled={pending}
                  aria-current={featured === value ? "page" : undefined}
                  onClick={() => listNavigate(value, selected)}
                >
                  {value ? t("forum.featured") : t("forum.latest")}
                </Button>
              ))}
            </div>
            <div className="my-3 min-w-0 lg:hidden">
              <PopularTagFilter
                popular={[
                  ...selected.filter((tag) => !popular.some((item) => item.id === tag.id)),
                  ...popular,
                ]}
                selected={selected}
                hrefForTags={(tags) =>
                  forumHref("/discussions", {
                    view: featured ? "featured" : null,
                    tag: tags.map((tag) => tag.id).sort((a, b) => a - b),
                  })
                }
                onChange={(tags) => listNavigate(featured, tags)}
                disabled={pending}
              />
            </div>
            <div className="mt-3 hidden flex-wrap gap-1 lg:flex">
              {selected.map((tag) => (
                <Button
                  type="button"
                  key={tag.id}
                  className="min-h-7 px-[7px] py-0.5 pointer-coarse:min-h-11"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    listNavigate(
                      featured,
                      selected.filter((t) => t.id !== tag.id),
                    )
                  }
                >
                  [{tag.name}] ×
                </Button>
              ))}
            </div>
            {filterError ? (
              <p role="alert" className="text-destructive">
                {filterError}
              </p>
            ) : visibleTopics.length ? (
              <section aria-label={t("forum.topics")} aria-busy={pending}>
                <div className="hidden gap-2 border-b border-border py-2 text-right text-xs text-muted md:grid md:grid-cols-[minmax(0,1fr)_72px_96px] lg:grid-cols-[minmax(0,1fr)_72px_72px_96px]">
                  <span className="min-w-0 flex-1" />
                  <span className="w-[72px] shrink-0">{t("forum.replyHeading")}</span>
                  <span className="hidden w-[72px] shrink-0 lg:block">{t("work.stats.viewsShort")}</span>
                  <span className="w-[96px] shrink-0">{t("forum.active")}</span>
                </div>
                <SharedSection name="topic-list" inputs={[listHref, visibleTopics, visibleTopics.map(item => isPostAuthorHidden(item.lastAuthor?.id))]}>
                  {visibleTopics.map((item) => (
                    <article
                      className="grid min-w-0 grid-cols-1 gap-2 border-b border-border py-4 hover:bg-[#e1ece5] focus-within:bg-[#e1ece5] dark:hover:bg-primary/15 dark:focus-within:bg-primary/15 md:grid-cols-[minmax(0,1fr)_72px_96px] md:items-center lg:grid-cols-[minmax(0,1fr)_72px_72px_96px]"
                      key={item.id}
                    >
                      <div className="min-w-0 flex-1">
                        {item.tags.length > 0 || item.featured || item.pinned || item.locked || item.saged ? (
                          <div className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-[3px] text-sm leading-[21px]">
                            {item.tags.map((tag) => (
                              <DiscussionTagLink key={tag.id} tag={tag} />
                            ))}
                            {item.featured || item.pinned || item.locked || item.saged ? (
                              <TopicStatus topic={item} compact />
                            ) : null}
                          </div>
                        ) : null}
                        <Link
                          className="line-clamp-2 wrap-anywhere text-base font-bold leading-6 text-foreground hover:text-primary"
                          to={forumHref(`/discussions/${item.id}`, {
                            from: listHref === "/discussions" ? null : listHref,
                          })}
                        >
                          {item.title}
                        </Link>
                        <div className="mt-2 flex flex-wrap items-center gap-x-1.5 text-xs leading-[18px] text-muted">
                          <ForumAuthorName author={item.author} />
                          <span className="inline-flex flex-wrap items-center gap-x-1.5 md:hidden">
                            <span>{t("forum.replyCount", { count: item.replies })}</span>
                            <Timestamp liveOnly value={item.activeAt} format="duration" />
                          </span>
                          {item.lastAuthor && !isPostAuthorHidden(item.lastAuthor.id) ? (
                            <span className="hidden md:inline">
                              {t("forum.lastReply")}
                              <ForumAuthorName author={item.lastAuthor} />
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <span className="hidden w-[72px] shrink-0 text-right font-mono text-sm tabular-nums md:block">
                        {item.replies}
                      </span>
                      <span className="hidden w-[72px] shrink-0 text-right font-mono text-sm tabular-nums lg:block">
                        {item.views}
                      </span>
                      <span className="hidden w-[96px] shrink-0 text-right text-muted md:flex md:items-center md:justify-end">
                        <Timestamp liveOnly value={item.activeAt} format="duration" className="leading-5" />
                      </span>
                    </article>
                  ))}
                </SharedSection>
              </section>
            ) : (
              <EmptyState
                title={
                  selected.length
                    ? t("forum.emptyTag")
                    : featured
                      ? t("forum.emptyFeatured")
                      : t("forum.empty")
                }
              />
            )}
            {topics ? (
              <PaginationLinks
                basePath="/discussions"
                page={topics.page}
                pageSize={topics.pageSize}
                total={topics.total}
                params={{
                  view: featured ? "featured" : undefined,
                  tag: selected.map((tag) => String(tag.id)),
                }}
              />
            ) : null}
          </div>
        </div>
      )}
      {draft?.mode === "topic" ? editor : null}
      {historyTarget ? <ForumHistoryDialog key={`${historyTarget.kind}:${historyTarget.id}`} target={historyTarget} onClose={() => {
        setSelectedHistory(null);
        if (linkedHistory) {
          const params = new URLSearchParams(location.search);
          params.delete("historyKind"); params.delete("historyId");
          void navigate(location.pathname + (params.size ? `?${params}` : ""), { replace: true });
        }
      }} /> : null}
      {action ? (
        <ForumActionDialog
          action={action}
          onClose={() => setAction(null)}
          onSuccess={() => {
            toast.success(
              action.kind === "report"
                ? t("forum.reportSent")
                : t("forum.actionSaved"),
            );
            if (action.kind !== "report") void refreshDetail(
              action.kind === "delete" || action.action === "hide"
                ? action.target
                : undefined,
              action.action === "hide",
            );
          }}
        />
      ) : null}
    </Container>
  );
}

function ForumFloorView({
  post,
  topic,
  viewer,
  page,
  hideDeletedContent,
  onlyAuthor,
  authorFilter,
  returnTo,
  emojis,
  initialExpanded,
  menu,
  onReply,
  editor,
  onLocationChange,
}: {
  post: ForumFloor;
  topic: ForumTopic;
  viewer: ForumViewer;
  page: number;
  hideDeletedContent: boolean;
  onlyAuthor: boolean;
  authorFilter: React.ReactNode;
  returnTo?: string;
  emojis: FaceEmoji[];
  initialExpanded: boolean;
  menu: (content: ForumContent) => React.ReactNode;
  onReply: (parent: ForumContent, reply?: ForumContent) => void;
  editor: React.ReactNode;
  onLocationChange: (href: string, replace?: boolean, targetId?: string) => void;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const location = useLocation();
  const toast = useToast();
  const isPostAuthorHidden = useIsPostAuthorHidden();
  const hidePost = isPostAuthorHidden(post.author?.id);
  const [expanded, setExpanded] = useState(initialExpanded),
    [commentEmojis, setCommentEmojis] = useState(emojis),
    [comments, setComments] = useState(post.comments),
    [preview, setPreview] = useState(post.commentPreview),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [liked, setLiked] = useState(post.liked),
    [likes, setLikes] = useState(post.likes),
    [liking, setLiking] = useState(false);
  const pendingCommentLikes = useRef(new Set<number>());
  const [likingComments, setLikingComments] = useState<number[]>([]);
  const [commentLikeStatus, setCommentLikeStatus] = useState("");
  const [contentSource, setContentSource] = useState({
    post,
    emojis,
    initialExpanded,
  });
  // Commit the requested comment page before the router restores hash scrolling.
  if (
    contentSource.post !== post ||
    contentSource.emojis !== emojis ||
    contentSource.initialExpanded !== initialExpanded
  ) {
    setContentSource({ post, emojis, initialExpanded });
    setComments(post.comments);
    setPreview(post.commentPreview);
    setLiked(post.liked);
    setLikes(post.likes);
    setCommentEmojis(emojis);
    if (initialExpanded) setExpanded(true);
  }
  async function load(page: number) {
    if (loading || pendingCommentLikes.current.size) return;
    setLoading(true);
    setError("");
    try {
      const result = await forumRequest<{
        comments: ForumPage<PublicForumContent>;
        likedComments: number[];
      }>(
        forumHref("/api/discussions", {
          op: "comments",
          postId: post.id,
          page,
        }),
      );
      const mapped = {
        ...result.comments,
        items: result.comments.items.map((item) => {
          const content = interactiveContent(item, topic, viewer, result.likedComments);
          content.capabilities.reply &&= post.state === "published";
          return content;
        }),
      };
      setCommentEmojis(
        await referencedForumEmojis(mapped.items.map((item) => item.body)),
      );
      setComments(mapped);
      if (result.comments.page === 1)
        setPreview(mapped.items.slice(0, FORUM_PREVIEW_SIZE));
      setExpanded(true);
      const params = new URLSearchParams(location.search);
      params.set("floor", String(post.postNumber));
      params.delete("comment");
      if (result.comments.page === 1) params.delete("commentPage");
      else params.set("commentPage", String(result.comments.page));
      onLocationChange(
        `${location.pathname}?${params}`,
        false,
        `floor-comments-${post.id}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : t("forum.loadFailed"));
    } finally {
      setLoading(false);
    }
  }
  async function toggleLike() {
    if (liking) return;
    setLiking(true);
    const next = !liked;
    setLiked(next);
    setLikes((n) => n + (next ? 1 : -1));
    try {
      const result = await forumRequest<{ liked: boolean; likes: number }>(
        "/api/discussions",
        { op: "like", postId: post.id, liked: next },
      );
      setLiked(result.liked);
      setLikes(result.likes);
    } catch (e) {
      setLiked(!next);
      setLikes((n) => n + (next ? -1 : 1));
      toast.error(e instanceof Error ? e.message : t("forum.likeFailed"));
    } finally {
      setLiking(false);
    }
  }
  function updateCommentLike(id: number, state: { liked: boolean; likes: number }) {
    const update = (comment: ForumContent) =>
      comment.id === id && comment.body !== null ? { ...comment, ...state } : comment;
    setComments((current) => ({ ...current, items: current.items.map(update) }));
    setPreview((current) => current.map(update));
  }
  async function toggleCommentLike(comment: ForumContent) {
    if (!comment.capabilities.like || pendingCommentLikes.current.has(comment.id)) return;
    setCommentLikeStatus("");
    pendingCommentLikes.current.add(comment.id);
    setLikingComments([...pendingCommentLikes.current]);
    const next = !comment.liked;
    updateCommentLike(comment.id, {
      liked: next,
      likes: Math.max(0, comment.likes + (next ? 1 : -1)),
    });
    try {
      const result = await forumRequest<{ liked: boolean; likes: number }>(
        "/api/discussions",
        { op: "like", target: { kind: "comment", id: comment.id }, liked: next },
      );
      updateCommentLike(comment.id, { liked: result.liked, likes: result.likes });
      setCommentLikeStatus(t("forum.likeStatus", { liked: result.liked ? "yes" : "no", count: result.likes }));
    } catch (e) {
      updateCommentLike(comment.id, { liked: comment.liked, likes: comment.likes });
      toast.error(e instanceof Error ? e.message : t("forum.likeFailed"));
    } finally {
      pendingCommentLikes.current.delete(comment.id);
      setLikingComments([...pendingCommentLikes.current]);
    }
  }
  const visibleComments = (expanded ? comments.items : preview)
    .filter(comment => !isPostAuthorHidden(comment.author?.id) && (!hideDeletedContent || comment.state !== "deleted"));
  return (
    <article
      className="scroll-mt-24 border-b border-border py-6 focus-visible:outline focus-visible:outline-primary target:bg-primary/5 md:flex md:gap-6"
      id={`post-${post.postNumber}`}
      tabIndex={-1}
      data-forum-post
    >
      {!hidePost && <div className="mb-3 flex min-w-0 items-center gap-2 md:mb-0 md:block md:w-[136px] md:shrink-0">
        {post.author ? (
          <>
            <UserAvatar
              displayName={post.author.name}
              userId={post.author.id}
              avatarBlobSha256={post.author.avatar}
              className="size-8 md:mb-2 md:size-10"
            />
            <div className="min-w-0 break-words text-sm">
              <ForumAuthorName author={post.author} />
            </div>
          </>
        ) : null}
      </div>}
      <div className="min-w-0 flex-1">
        {hidePost && <span className="font-mono text-xs text-muted">#{post.postNumber}</span>}
        {!hidePost && (post.body !== null ? (
          <SharedSection name="forum-post" inputs={[topic.id, post.postNumber, post.body, post.images, emojis]}>
              <ForumImages
                diceKey={`${topic.id}/${post.postNumber}`}
                body={post.body || (post.images.length ? "" : t("forum.imagesRemoved"))}
                images={post.images}
                emojis={emojis}
              />
          </SharedSection>
        ) : (
          <p className="text-sm text-muted">
            {post.state === "deleted"
              ? t("comment.deletedReply")
              : post.state === "hidden"
                ? t("forum.replyHidden")
                : t("forum.contentUnavailable")}
          </p>
        ))}
        {!hidePost && <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted">
          <span className="flex flex-wrap items-center gap-1">
            <Link
              to={forumTargetHref(
                { kind: "post", id: post.id },
                topic.id,
                post.postNumber,
              )}
              className="font-mono hover:text-primary"
            >
              #{post.postNumber}
            </Link>
            <Timestamp value={post.createdAt} />
            {post.editedAt ? <span>{t("comment.edited")}</span> : null}
          </span>
          <div className="ml-auto flex items-center gap-0">
            {post.capabilities.like || post.body !== null ? (
              <Button
                className={cn(
                  "min-h-10 px-2",
                  !post.capabilities.like && "disabled:opacity-100",
                )}
                size="sm"
                variant="ghost"
                type="button"
                disabled={!post.capabilities.like || liking}
                aria-label={
                  t("comment.likeCount", { state: liked ? "unlike" : "like", count: likes })
                }
                aria-pressed={liked}
                onClick={() => void toggleLike()}
              >
                <ThumbsUp
                  aria-hidden
                  fill={liked ? "currentColor" : "none"}
                  className={liked ? "size-4 text-primary" : "size-4"}
                />
                <span className={liked ? "text-primary" : undefined}>
                  {likes}
                </span>
              </Button>
            ) : null}
            {authorFilter}
            {post.capabilities.reply ? (
              <Button
                className="min-h-10 px-2"
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => onReply(post)}
              >
                <MessageSquare className="size-4" />
                {t("comment.reply")}
              </Button>
            ) : null}
            {!viewer && post.postNumber > 1 && post.body !== null && !topic.locked ? (
              <Link
                className="p-2 text-sm text-primary"
                to={`/login?next=${encodeURIComponent(
                  forumHref(`/discussions/${topic.id}`, {
                    page,
                    onlyAuthor: onlyAuthor ? "1" : null,
                    floor: post.postNumber,
                    commentPage: comments.page,
                    from: returnTo,
                    reply: post.postNumber,
                  }) + `#post-${post.postNumber}`,
                )}`}
              >
                {t("forum.loginShortReply")}
              </Link>
            ) : null}
            {menu(post)}
          </div>
        </div>}
        {post.postNumber > 1 && post.commentsAvailable && (visibleComments.length > 0 || post.comments.total > FORUM_PREVIEW_SIZE || editor) ? (
          <section
            id={`floor-comments-${post.id}`}
            aria-label={t("comment.replies", { floor: post.postNumber })}
            tabIndex={-1}
            className={nestedRepliesClassName}
          >
            {visibleComments.map((comment) => (
              <NestedReply
                key={comment.id}
                id={`comment-${comment.id}`}
                metadata={<>
                    <Timestamp value={comment.createdAt} />
                    {comment.editedAt ? <span>{t("comment.edited")}</span> : null}
                </>}
                actions={<>
                  {comment.body !== null ? (
                    <Button
                      className={cn("min-h-10 px-2", !comment.capabilities.like && "disabled:opacity-100")}
                      size="sm"
                      variant="ghost"
                      type="button"
                      disabled={!comment.capabilities.like || loading || likingComments.includes(comment.id)}
                      aria-label={t("comment.likeCount", { state: comment.liked ? "unlike" : "like", count: comment.likes })}
                      aria-pressed={comment.liked}
                      onClick={() => void toggleCommentLike(comment)}
                    >
                      <ThumbsUp
                        aria-hidden
                        fill={comment.liked ? "currentColor" : "none"}
                        className={comment.liked ? "size-4 text-primary" : "size-4"}
                      />
                      <span className={comment.liked ? "text-primary" : undefined}>{comment.likes}</span>
                    </Button>
                  ) : null}
                  {comment.capabilities.reply ? (
                    <Button
                      className="min-h-10 px-2"
                      size="sm"
                      variant="ghost"
                      type="button"
                      onClick={() => onReply(post, comment)}
                    >
                      {t("comment.reply")}
                    </Button>
                  ) : null}
                  {menu(comment)}
                </>}
              >
                  {comment.author ? (
                    <>
                      <ForumAuthorName author={comment.author} />
                      {comment.replyTo && !isPostAuthorHidden(comment.replyTo.author?.id) ? (
                        <>
                          {" "}
                          {t("forum.replyPrefix")}
                          {comment.replyTo.author ? (
                            <ForumAuthorName author={comment.replyTo.author} />
                          ) : (
                            t("comment.unavailableReply")
                          )}
                        </>
                      ) : null}
                      {locale === "en" ? ": " : "："}
                      <ForumBody
                        body={comment.body!}
                        emojis={commentEmojis}
                        inline
                      />
                    </>
                  ) : (
                    <span className="text-muted">
                      {comment.state === "deleted"
                        ? t("comment.deletedReply")
                        : comment.state === "hidden"
                          ? t("forum.replyHidden")
                          : t("forum.contentUnavailable")}
                    </span>
                  )}
              </NestedReply>
            ))}
            {post.comments.total > 5 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-expanded={expanded}
                aria-controls={`floor-comments-${post.id}`}
                disabled={loading || likingComments.length > 0}
                onClick={() => {
                  if (expanded) {
                    setExpanded(false);
                    const p = new URLSearchParams(location.search);
                    if (p.get("floor") === String(post.postNumber)) {
                      p.delete("floor");
                      p.delete("commentPage");
                      p.delete("comment");
                      onLocationChange(
                        location.pathname + (p.size ? `?${p}` : ""),
                        true,
                      );
                    }
                  } else void load(comments.page);
                }}
              >
                {loading
                  ? t("comment.loading")
                  : expanded
                    ? t("comment.collapse")
                    : t("comment.expand", { count: post.comments.total - preview.length })}
              </Button>
            ) : null}
            {expanded && comments.total > comments.pageSize ? (
              <PaginationLinks
                ariaLabel={t("comment.repliesPagination", { floor: post.postNumber })}
                className="my-2"
                page={comments.page}
                pageSize={comments.pageSize}
                total={comments.total}
                disabled={loading || likingComments.length > 0}
                onPageChange={(page) => void load(page)}
              />
            ) : null}
            {editor}
            <span className="sr-only" role="status">{commentLikeStatus}</span>
          </section>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
            <Button
              type="button"
              variant="ghost"
              onClick={() => void load(comments.page)}
            >
              {t("core.action.retry")}
            </Button>
          </p>
        ) : null}
      </div>
    </article>
  );
}
