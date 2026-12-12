import { SharedSection } from "@/app/documents/section";
import type { WorkFavoriteUpdate } from "@/lib/user-tags";
import { DetailPageLayout, DetailPageShell } from "@/app/components/ui/detail-page-layout";
import { WorkOverviewSidebar } from "@/app/components/work/work-overview-sidebar";
import { WorkPageHeader } from "@/app/components/work/work-page-header";
import { WorkViewTracker } from "@/app/components/work/work-view-tracker";
import { formatNumber } from "@/lib/format";
import { tagHref } from "@/lib/user-tags";
import { AlertTriangle } from "lucide-react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { WorkMediaGallery } from "./work-media-gallery";
import { WorkDescription } from "./work-description";
import { WorkDiscussionSection, useWorkCollections } from "@/app/components/work/work-discussion-section";
import { useWorkFavorite } from "@/app/components/work/use-work-favorite";
import type { ReactNode } from "react";
import type { GameDetailData } from "./detail.server";

export function GameDetail({ data, children, castCount, relationCount }: {
  data: Omit<GameDetailData, "work" | "relationCards"> & { work: Omit<GameDetailData["work"], "characters" | "relations" | "translations" | "parallelTranslations" | "media"> };
  children: ReactNode;
  castCount: number;
  relationCount: number;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const { work, sidebar, canPinComments, title, current, primaryMedia, media, tags: initialTags, comments, collections: initialCollections } = data;
  const { collections, refreshCollections } = useWorkCollections(work.id, initialCollections);
  const favorite = useWorkFavorite(sidebar.community, initialTags);
  const { community, tags } = favorite;
  async function onFavoriteSaved(update: WorkFavoriteUpdate) {
    favorite.onSaved(update);
    await refreshCollections();
  }
  const { currentUser } = sidebar;
  return (
    <DetailPageShell key={`${work.id}:${currentUser?.id ?? "anonymous"}`}>
      <WorkViewTracker workId={work.id} />
      <WorkPageHeader
        chineseTitle={work.chineseTitle}
        coverBlobSha256={primaryMedia}
        engineFamily={work.engineFamily}
        language={work.language}
        originalTitle={work.originalTitle}
        tabs={[
          { href: "#sec-intro", label: t("work.overview"), active: true },
          ...(current
            ? [
                {
                  href: `/play/${work.id}`,
                  label: t("work.play"),
                  reloadDocument: true,
                },
              ]
            : []),
          ...(media.length
            ? [{ href: "#sec-gallery", label: t("work.gallery"), count: media.length }]
            : []),
          ...(castCount
            ? [
                {
                  href: "#sec-cast",
                  label: t("core.nav.characters"),
                  count: castCount,
                },
              ]
            : []),
          ...(relationCount
            ? [
                {
                  href: "#sec-relations",
                  label: t("work.relations"),
                  count: relationCount,
                },
              ]
            : []),
          {
            href: "#sec-comments",
            label: t("work.comments"),
          },
        ]}
      />

      <DetailPageLayout
        sidebarLabel={t("work.sidebar")}
        main={
          <>
            <section
              aria-labelledby="intro-title"
              className="scroll-mt-28 py-4.5"
              id="sec-intro"
            >
              <div className="mb-3.5 flex items-baseline justify-between gap-4">
                <h2 className="m-0 text-base font-bold" id="intro-title">
                  {t("work.intro")}
                </h2>
              </div>
              {work.usesUnsupportedManiac ? (
                <div
                  className="mb-3.5 flex gap-2.5 rounded-lg border border-[#b47800]/35 bg-[#fff7df] px-3 py-2.5 text-sm text-[#684a00] dark:border-warning-border dark:bg-warning-surface dark:text-warning"
                  role="note"
                >
                  <AlertTriangle
                    aria-hidden
                    className="mt-0.5 shrink-0"
                    size={16}
                  />
                  <span>{t("work.maniac")}</span>
                </div>
              ) : null}
              {work.description ? (
                <SharedSection name="work-description" inputs={work.description}>
                  <WorkDescription key={work.description} description={work.description} />
                </SharedSection>
              ) : (
                <p className="text-sm text-muted">{t("work.noDescription")}</p>
              )}
              {tags.length ? (
                <div aria-label={t("library.tags")} className="mt-4 flex flex-wrap gap-2">
                  {tags.map((tag) => (
                    <Link
                      className={tag.source === "public"
                        ? "inline-flex min-h-7.5 items-center gap-1.5 rounded-full border border-secondary/30 px-2.75 py-1 text-sm font-medium text-secondary hover:border-secondary hover:bg-secondary/10"
                        : "inline-flex min-h-7.5 items-center gap-1.5 rounded-full border border-primary/30 px-2.75 py-1 text-sm font-medium text-primary hover:border-primary hover:bg-primary/10"}
                      to={tagHref(tag.name, tag.source === "public" ? "all" : "user")}
                      key={tag.name}
                    >
                      {tag.name}
                      <small className="font-mono text-[10px] font-normal tabular-nums" aria-label={t("work.tagUses", { count: tag.usageCount })}>{formatNumber(tag.usageCount, locale)}</small>
                    </Link>
                  ))}
                </div>
              ) : null}
            </section>

            {media.length ? (
              <section
                aria-labelledby="gallery-title"
                className="scroll-mt-28 border-t border-border py-4.5"
                id="sec-gallery"
              >
                <div className="mb-3.5 flex items-baseline justify-between gap-4">
                  <h2 className="m-0 text-base font-bold" id="gallery-title">
                    {t("work.gallery")}
                  </h2>
                  <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted">
                    {t("work.galleryCount", { count: media.length })}
                  </span>
                </div>
                <SharedSection name="work-gallery" inputs={[media, title]}>
                  <WorkMediaGallery items={media} title={title} />
                </SharedSection>
              </section>
            ) : null}

            {children}

            <WorkDiscussionSection key={`${work.id}/${currentUser?.id ?? 0}`}
              workId={work.id}
              currentUserId={currentUser?.id ?? null}
              canPin={canPinComments}
              commentCount={community.commentCount}
              comments={comments}
              collections={collections}
            />
          </>
        }
        sidebar={<WorkOverviewSidebar work={work} data={{ ...sidebar, community }} onFavoriteSaved={onFavoriteSaved} favoriteSummary="tags" />}
      />
    </DetailPageShell>
  );
}
