import { translate } from "@/lib/i18n/core";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { AdminDiscussions } from "./workspace";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [translate(locale, "admin.discussions.title"), translate(locale, "admin.characterIndex.console")],
    page: loaderData?.data.page,
  }, error, locale);
};

export default function AdminDiscussionsPage() {
  const { viewer, p, view, query, state, data } =
    useLoaderData<typeof loader>();
  return (
    <AdminDiscussions
      key={JSON.stringify(p)}
      data={data}
      view={view}
      query={query}
      state={state}
      viewer={viewer}
    />
  );
}
