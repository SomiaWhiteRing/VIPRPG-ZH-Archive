import { translate } from "@/lib/i18n/core";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { AdminDiscussionTags } from "./workspace";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [translate(locale, "admin.discussionTags.title"), translate(locale, "admin.characterIndex.console")],
    page: loaderData?.renderData0.page,
  }, error, locale);
};

export default function DiscussionTagsPage() {
  const { p, query, state, renderData0 } = useLoaderData<typeof loader>();
  return (
    <AdminDiscussionTags
      key={JSON.stringify(p)}
      data={renderData0}
      query={query}
      state={state}
    />
  );
}
