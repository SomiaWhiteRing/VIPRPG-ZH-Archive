import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { type MetaFunction, useLoaderData } from "react-router";
import { ResourceEditor } from "./editor";
import { translate } from "@/lib/i18n/core";
import type { loader } from "./detail.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [loaderData?.data.resource.name ?? translate(locale, "core.nav.resources"), translate(locale, "admin.characterIndex.console")],
  }, error, locale);
};

export default function AdminResource() {
  const { data } = useLoaderData<typeof loader>();
  return <ResourceEditor key={data.resource.id} initial={data} />;
}
