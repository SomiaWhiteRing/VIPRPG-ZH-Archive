import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { CharacterDetail } from "./detail";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors(loaderData?.pageMetadata, error, locale);
};

export default function CharacterDetailPage() {
  const data = useLoaderData<typeof loader>();
  return <CharacterDetail data={data} />;
}
