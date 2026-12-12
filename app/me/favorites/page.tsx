import { WorkFavoriteButton } from "@/app/components/work/work-favorite-button";
import { FavoriteLibrary } from "@/app/me/favorite-library";
import { AccountPageHeader } from "@/app/me/account-page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { useRouteRefresh } from "@/app/components/use-route-refresh";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: translate(locale, "favorites.mine"), page: loaderData?.page }, error, locale);
};

export default function FavoritesPage() {
  const t = useMessages();
  const { data, refresh } = useRouteRefresh(useLoaderData<typeof loader>());
  return (
    <div>
      <AccountPageHeader title={t("timeline.feed.kind.favorite")} subtitle={data.unavailable.total > 0
        ? t("favorites.accessible", { count: data.total, unavailable: data.unavailable.total })
        : t("favorites.total", { count: data.total })} />
      <FavoriteLibrary data={data} currentUserId={data.currentUserId} unavailableCount={data.unavailable.total} onSaved={refresh} />
      {data.unavailable.total > 0 ? (
        <section className="mt-6" aria-labelledby="unavailable-favorites-title">
          <h2 id="unavailable-favorites-title" className="text-lg font-semibold">{t("favorites.unavailable", { count: data.unavailable.total })}</h2>
          <p className="text-sm text-muted">{t("favorites.help")}</p>
          <ul className="grid gap-2">
            {data.unavailable.items.map(({ workId }) => {
              const title = t("favorites.work", { id: workId });
              return (
                <li key={workId} className="flex items-center justify-between gap-3">
                  <span>{title}</span>
                  <WorkFavoriteButton onSaved={refresh} appearance="remove" currentUserId={data.currentUserId} initialFavorited workId={workId} workTitle={title} />
                </li>
              );
            })}
          </ul>
          <nav aria-label={t("favorites.pages")} className="mt-3 flex gap-4">
            {data.unavailablePrevious ? <Link to={data.unavailablePrevious}>{t("pagination.previous")}</Link> : null}
            {data.unavailableNext ? <Link to={data.unavailableNext}>{t("pagination.next")}</Link> : null}
          </nav>
        </section>
      ) : null}
    </div>
  );
}
