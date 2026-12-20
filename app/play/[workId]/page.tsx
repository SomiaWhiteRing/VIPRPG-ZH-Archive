import { workTitle } from "@/lib/i18n/content-names";
import type { WorkFavoriteUpdate } from "@/lib/user-tags";
import { WorkDiscussionSection, useWorkCollections } from "@/app/components/work/work-discussion-section";
import { DetailPageShell } from "@/app/components/ui/detail-page-layout";
import { WorkCommunityStats } from "@/app/components/work/work-community-stats";
import { WorkFavoriteButton } from "@/app/components/work/work-favorite-button";
import { useWorkFavorite } from "@/app/components/work/use-work-favorite";
import { WorkPageHeader, WorkPageNotice } from "@/app/components/work/work-page-header";
import { WorkSidebarInfo } from "@/app/components/work/work-sidebar-info";
import { WorkViewTracker } from "@/app/components/work/work-view-tracker";
import { WebPlayClient } from "@/app/play/[workId]/web-play-client";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { AlertTriangle } from "lucide-react";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { useSyncExternalStore } from "react";
import { isAndroidClient } from "@/lib/browser/client-environment";
import { LocalInstallButton } from "@/app/games/[id]/local-install-button";
import { translate } from "@/lib/i18n/core";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import type { loader } from "./page.server";

const subscribeEnvironment = () => () => {};

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors(
    { title: [loaderData ? workTitle(locale, loaderData.work) : translate(locale, "work.detail"), translate(locale, "work.play")] },
    error,
    locale,
  );
};

export default function WebPlayPage() {
  const t = useMessages();
  const locale = useUiLocale();
  const { archiveId, currentUser, work, community: initialCommunity, comments, canPinComments, collections: initialCollections, current, metadata } =
    useLoaderData<typeof loader>();
  const favorite = useWorkFavorite(initialCommunity);
  const { community } = favorite;
  const { collections, refreshCollections } = useWorkCollections(work.id, initialCollections);
  async function onFavoriteSaved(update: WorkFavoriteUpdate) {
    favorite.onSaved(update);
    await refreshCollections();
  }
  const native = useSyncExternalStore(subscribeEnvironment, isAndroidClient, () => false);
  if (native) return <DetailPageShell>
    <WorkPageHeader chineseTitle={work.chineseTitle} originalTitle={work.originalTitle}
      coverBlobSha256={work.coverBlobSha256} engineFamily={work.engineFamily} language={work.language}
      tabs={[{ href: `/games/${work.id}`, label: t("work.overview") }]} />
    <div className="mx-auto max-w-md py-8">
      <LocalInstallButton id={archiveId} bytes={metadata.installTotalSizeBytes} title={workTitle(locale, work)} workId={work.id} coverBlobSha256={work.coverBlobSha256} />
    </div>
  </DetailPageShell>;
  return (
    <DetailPageShell
      key={`${metadata.workId}:${currentUser?.id ?? "anonymous"}`}
    >
      <WorkViewTracker workId={work.id} />
      <WorkPageHeader
        chineseTitle={work.chineseTitle}
        coverBlobSha256={work.coverBlobSha256}
        engineFamily={work.engineFamily}
        language={work.language}
        originalTitle={work.originalTitle}
        tabs={[
          { href: `/games/${work.id}`, label: t("work.overview") },
          { href: `/play/${work.id}`, label: t("work.play"), active: true },
          {
            href: "#sec-comments",
            label: t("work.comments"),
          },
        ]}
      />
      <WebPlayClient
        comments={
          <WorkDiscussionSection key={`${work.id}/${currentUser?.id ?? 0}`}
            currentUserId={currentUser?.id ?? null}
            workId={work.id}
            canPin={canPinComments}
            commentCount={community.commentCount}
            comments={comments}
            collections={collections}
          />
        }
        engagement={
          <WorkFavoriteButton
            summary="counts"
            onSaved={onFavoriteSaved}
            currentUserId={currentUser?.id ?? null}
            initialFavorited={community.favoritedByMe}
            workId={work.id}
          />
        }
        metadata={metadata}
        notice={
          work.usesUnsupportedManiac ? (
            <WorkPageNotice>
              <AlertTriangle
                aria-hidden
                className="mt-0.5 shrink-0"
                size={16}
              />
              <span>{t("work.maniac")}</span>
            </WorkPageNotice>
          ) : null
        }
        secondary={<WorkSidebarInfo current={current} work={work} />}
        stats={
          <WorkCommunityStats
            commentCount={community.commentCount}
            favoriteCount={community.favoriteCount}
            collectionHref="?tab=collections#sec-comments"
            playerCount={community.playerCount}
            viewCount={community.viewCount}
          />
        }
      />
    </DetailPageShell>
  );
}
