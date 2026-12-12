import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { DiscussionList } from "@/app/components/profile/discussion-list";
import { useIsPostAuthorHidden } from "@/app/components/use-is-post-author-hidden";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "publicProfile.discussionTab");
  const name = loaderData?.user.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title, page: loaderData?.result.page }, error, locale);
};

export default function PublicDiscussions() {
  const t = useMessages();
  const { user, result } = useLoaderData<typeof loader>();
  const hidePosts = useIsPostAuthorHidden()(user.id);
  return (
    <section aria-label={t("publicProfile.discussionTab")}>
      {!hidePosts && <DiscussionList items={result.items} />}
      <PaginationLinks
        basePath={`/users/${user.id}/discussions`}
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
      />
    </section>
  );
}
