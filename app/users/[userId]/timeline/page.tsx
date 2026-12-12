import { useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { useLoaderData, type MetaFunction } from "react-router";
import { TimelineWorkspace } from "@/app/components/timeline/timeline-workspace";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "timeline.settings.title");
  return pageMetaDescriptors({ title: loaderData?.displayName ? [loaderData.displayName, title] : title }, error, locale);
};

export default function UserTimelinePage() {
  const t = useMessages();
  const values = useLoaderData<typeof loader>();
  useCatalogRevalidation(values.shell, false);
  if (values.shell) return null;
  return <section aria-label={t("timeline.settings.personal")}><TimelineWorkspace {...values} profile showAuthor={false} /></section>;
}

export { TimelineError as ErrorBoundary } from "@/app/components/timeline/timeline-error";
