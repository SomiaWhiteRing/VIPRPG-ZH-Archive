import { translate } from "@/lib/i18n/core";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { type MetaFunction, useLoaderData } from "react-router";
import { ResourceManager } from "./manager";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.resources.title"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

export default function AdminResources() {
  return (
    <ResourceManager resources={useLoaderData<typeof loader>().resources} />
  );
}
