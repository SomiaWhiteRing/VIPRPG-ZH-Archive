import { workTitle } from "@/lib/i18n/content-names";
import { translate } from "@/lib/i18n/core";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { GameLibrary } from "@/app/components/library/game-library";
import { WorkFavoriteButton } from "@/app/components/work/work-favorite-button";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { useRouteRefresh } from "@/app/components/use-route-refresh";
import { useState } from "react";
import type { WorkFavoriteUpdate } from "@/lib/user-tags";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "timeline.feed.kind.favorite");
  const name = loaderData?.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title, page: loaderData?.page }, error, locale);
};

export default function PublicFavorites() {
  const t = useMessages();
  const locale = useUiLocale();
  const { data, refresh } = useRouteRefresh(useLoaderData<typeof loader>());
  const [snapshot, setSnapshot] = useState({ source: data, updates: new Map<number, WorkFavoriteUpdate>() });
  const updates = snapshot.source === data ? snapshot.updates : new Map<number, WorkFavoriteUpdate>();
  const ownsList = data.ownerUserId === data.currentUserId;
  async function onSaved(workId: number, update: WorkFavoriteUpdate) {
    if (ownsList || update.favoriteCount === undefined) { await refresh(); return; }
    setSnapshot((previous) => ({ source: data,
      updates: new Map(previous.source === data ? previous.updates : []).set(workId, update) }));
  }
  const works = data.works.map((work) => ({ ...work, favoriteCount: updates.get(work.id)?.favoriteCount ?? work.favoriteCount }));
  return (
    <GameLibrary
      data={{ ...data, works }}
      basePath={data.base}
      emptyTitle={data.hasFilters ? t("publicProfile.noFilteredFavorites") : t("publicProfile.noFavorites")}
      renderWorkActions={(work) => (
        <WorkFavoriteButton
          summary={ownsList ? undefined : "counts"}
          onSaved={(update) => onSaved(work.id, update)}
          appearance="compact"
          currentUserId={data.currentUserId}
          initialFavorited={updates.get(work.id)?.favorited ?? data.favoriteWorkIds.includes(work.id)}
          workId={work.id}
          workTitle={workTitle(locale, work)}
        />
      )}
    />
  );
}
