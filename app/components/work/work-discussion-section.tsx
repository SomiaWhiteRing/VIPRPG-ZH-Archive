import { ClientOnly } from "@/app/components/ui/client-only";
import { UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { useMessages, useNavigationLocale, useUiLocale } from "@/lib/i18n/react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useState } from "react";
import { useLocation, useNavigate, useRevalidator } from "react-router";
import { CommentPanel } from "@/app/components/comments/comment-panel";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { EmptyState } from "@/app/components/ui/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/app/components/ui/tabs";
import { UserAvatar } from "@/app/components/ui/user-avatar";
import type { RootCommentPage, WorkCollection } from "@/lib/dto/db/work-community";
import { formatDate, formatExactTimestamp, parseTimestamp } from "@/lib/format";
import { requestJson } from "@/lib/ui/api-response";

type WorkCollections = { items: WorkCollection[]; total: number; page: number; pageSize: number };

export function useWorkCollections(workId: number, initialCollections: WorkCollections) {
  const t = useMessages();
  const [snapshot, setSnapshot] = useState({ source: initialCollections, collections: initialCollections });
  const collections = snapshot.source === initialCollections ? snapshot.collections : initialCollections;
  async function refreshCollections() {
    const result = await requestJson<{ ok: true; collections: WorkCollections }>(
      `/api/works/${workId}/collections?notes=1&page=${collections.page}`, {}, t("discussion.loadNotes"),
    );
    setSnapshot({ source: initialCollections, collections: result.collections });
  }
  return { collections, refreshCollections };
}

export function WorkDiscussionSection({ workId, currentUserId, canPin, commentCount, comments, collections }: {
  workId: number;
  currentUserId: number | null;
  canPin: boolean;
  commentCount: number;
  comments: RootCommentPage | null;
  collections: WorkCollections;
}) {
  const t = useMessages();
  const { search, hash } = useLocation();
  const searchParams = new URLSearchParams(search);
  const locale = useUiLocale();
  const navigationLocale = useNavigationLocale();
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const activeTab = searchParams.get("tab") === "collections" ? "collections" : "comments";
  // A signed-in visitor may have an unsent editor draft. Mount it only after
  // the comments tab has actually been opened, and keep its identity across tab changes.
  const [visited, setVisited] = useState(!!comments);
  if (comments && !visited) setVisited(true);
  const keepEditor = !!currentUserId && visited;
  function navigateTab(tab: string, page?: number) {
    const params = new URLSearchParams(search);
    params.set("tab", tab);
    if (navigationLocale) params.set(UI_LOCALE_PARAM, navigationLocale);
    if (page !== undefined) params.set("page", String(page));
    void navigate({ search: params.toString(), hash: page === undefined ? hash : "#sec-comments" }, { preventScrollReset: true });
  }
  const panel = (comments || keepEditor) && <CommentPanel
    inactive={!comments}
    onChanged={() => { void revalidator.revalidate(); }}
    currentUserId={currentUserId}
    canPin={canPin}
    initialComments={comments?.items ?? []}
    initialTotal={comments?.total ?? 0}
    target={{ kind: "work", id: workId }}
  />;
  return (
    <section
      aria-labelledby="comments-title"
      className="scroll-mt-28 border-t border-border py-4.5"
      id="sec-comments"
    >
      <Tabs value={activeTab} onValueChange={navigateTab}>
        <TabsList aria-label={t("work.comments")} id="comments-title">
          <TabsTrigger value="comments">{t("discussion.tabComments", { count: commentCount })}</TabsTrigger>
          <TabsTrigger value="collections">{t("discussion.tabNotes", { count: collections.total })}</TabsTrigger>
        </TabsList>
        <TabsContent value="comments" forceMount={keepEditor ? true : undefined} className="data-[state=inactive]:hidden">
          {currentUserId ? <ClientOnly>{panel}</ClientOnly> : panel}
        </TabsContent>
        <TabsContent value="collections">
          {collections.items.length ? (
            <ul className="grid gap-7">
              {collections.items.map((entry) => (
                <li className="flex min-w-0 items-start gap-3.5" key={entry.userId}>
                  <Link className="shrink-0" to={`/users/${entry.userId}`}>
                    <UserAvatar userId={entry.userId} avatarBlobSha256={entry.avatarBlobSha256} displayName={entry.displayName} size={48} />
                  </Link>
                  <div className="min-w-0 flex-1">
                    <div className="border-b border-border pb-1">
                      <Link className="wrap-anywhere text-sm font-bold text-foreground hover:text-primary hover:underline" to={`/users/${entry.userId}`}>
                        {entry.displayName}
                      </Link>
                    </div>
                    <time className="mt-1 block text-xs text-muted" dateTime={parseTimestamp(entry.favoritedAt).toISOString()} title={formatExactTimestamp(entry.favoritedAt)}>
                      {formatDate(entry.favoritedAt, { locale })}
                    </time>
                    {entry.note ? <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-black dark:text-foreground">{entry.note}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : <EmptyState title={t("discussion.noNotes")} />}
          <PaginationLinks page={collections.page} pageSize={collections.pageSize} total={collections.total}
            onPageChange={(page) => navigateTab("collections", page)} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
