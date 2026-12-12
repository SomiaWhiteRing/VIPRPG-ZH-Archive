import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DiscussionWorkspace } from "./workspace";
import { translate } from "@/lib/i18n/core";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors(
    {
      title: translate(locale, loaderData?.featured ? "forum.featuredTitle" : "core.nav.discussions"),
      page: loaderData?.topics?.page,
    },
    error, locale,
  );
};

export default function DiscussionsPage() {
  const { viewer, featured, selected, topics, filterError, renderData0 } =
    useLoaderData<typeof loader>();
  return (
    <DiscussionWorkspace
      viewer={viewer}
      emojis={[]}
      topics={topics}
      selected={selected}
      popular={renderData0.tags}
      featured={featured}
      filterError={filterError}
    />
  );
}

export { default as ErrorBoundary } from "@/app/discussions/error";
