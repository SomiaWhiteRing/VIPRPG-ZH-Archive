import { translate } from "@/lib/i18n/core";
import { useLoaderData, type MetaFunction } from "react-router";
import { TimelinePageContent } from "@/app/components/timeline/timeline-page-content";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: translate(locale, "timeline.settings.title") }, error, locale);
};

export default function TimelinePage() {
  return <TimelinePageContent values={useLoaderData<typeof loader>().values} basePath="/timeline" />;
}

export { TimelineError as ErrorBoundary } from "@/app/components/timeline/timeline-error";
