import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { GameLibrary } from "@/app/components/library/game-library";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "account.nav.history");
  const name = loaderData?.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title, page: loaderData?.page }, error, locale);
};

export default function PublicHistory() {
  const t = useMessages();
  const data = useLoaderData<typeof loader>();
  return (
    <section aria-label={t("publicProfile.history")}>
      <GameLibrary data={data} basePath={data.base} emptyTitle={t("publicProfile.noHistory")} />
    </section>
  );
}
