import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { GameLibrary } from "@/app/components/library/game-library";
import { AccountPageHeader } from "@/app/me/account-page-header";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: translate(locale, "account.nav.history"), page: loaderData?.page }, error, locale);
};

export default function HistoryPage() {
  const t = useMessages();
  const data = useLoaderData<typeof loader>();
  return (
    <div>
      <AccountPageHeader
        title={t("account.nav.history")}
        subtitle={t("favorites.total", { count: data.total })}
      />
      <GameLibrary data={data} basePath="/me/history" emptyTitle={t("account.activity.noHistory")} />
    </div>
  );
}
