import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { PageHeader } from "@/app/components/ui/page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { useLoaderData, type MetaFunction } from "react-router";
import { HomeRecommendationsEditor } from "./editor";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.dashboard.recommendations"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

export default function HomeRecommendationsPage() {
  const t = useMessages();
  const { works } = useLoaderData<typeof loader>();
  return (
    <main>
      <PageHeader compact title={t("admin.dashboard.recommendations")} subtitle={t("admin.recommendations.subtitle")} />
      <HomeRecommendationsEditor initialWorks={works} />
    </main>
  );
}
