import { useLoaderData, type MetaFunction } from "react-router";
import { HomeWorkspace } from "@/app/components/home/home-workspace";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { translate } from "@/lib/i18n/core";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: translate(locale, "core.nav.explore"),
    alternates: { canonical: loaderData?.canonical } }, error, locale);
};

export default function ExplorePage() {
  return <HomeWorkspace {...useLoaderData<typeof loader>()} />;
}
