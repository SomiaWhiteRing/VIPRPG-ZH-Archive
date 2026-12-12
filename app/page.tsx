import { lazy, Suspense } from "react";
import { useLoaderData, type MetaFunction } from "react-router";
import { HomeWorkspace } from "@/app/components/home/home-workspace";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { translate } from "@/lib/i18n/core";
import type { loader } from "./page.server";

const TimelinePageContent = lazy(() => import("@/app/components/timeline/timeline-page-content")
  .then(({ TimelinePageContent }) => ({ default: TimelinePageContent })));

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors(loaderData?.mode === "timeline"
    ? { title: translate(locale, "core.nav.timeline") }
    : { alternates: { canonical: loaderData?.canonical } }, error, locale);
};

export default function HomePage() {
  const result = useLoaderData<typeof loader>();
  return result.mode === "timeline"
    ? (
      <Suspense fallback={<div aria-hidden className="min-h-dvh" />}>
        <TimelinePageContent values={result.values} basePath="/" />
      </Suspense>
    )
    : <HomeWorkspace {...result.values} />;
}
