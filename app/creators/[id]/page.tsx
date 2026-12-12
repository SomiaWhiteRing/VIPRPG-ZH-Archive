import { translate } from "@/lib/i18n/core";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { CreatorDetail } from "./detail";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: loaderData?.creator.name || translate(locale, "creator.detail") }, error, locale);
};

export default function CreatorDetailPage() {
  const data = useLoaderData<typeof loader>();
  return <CreatorDetail data={data} />;
}
