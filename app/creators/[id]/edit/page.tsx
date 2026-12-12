import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { CreatorEditor } from "./editor";
import { translate } from "@/lib/i18n/core";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [translate(locale, "creator.edit.title"), loaderData?.creator.name || translate(locale, "work.credit.author")],
  }, error, locale);
};

export default function CreatorEditPage() {
  const { creator } = useLoaderData<typeof loader>();
  return <CreatorEditor key={creator.id} creator={creator} />;
}
