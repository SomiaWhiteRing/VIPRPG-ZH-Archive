import { translate } from "@/lib/i18n/core";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { CreatorsView } from "./view";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "creator.title");
  return pageMetaDescriptors({ title: loaderData?.query ? [translate(locale, "search.titleQuery", { query: loaderData.query }), title] : title, page: loaderData?.result.page }, error, locale);
};

export default function CreatorsPage() {
  return <CreatorsView {...useLoaderData<typeof loader>()} />;
}
