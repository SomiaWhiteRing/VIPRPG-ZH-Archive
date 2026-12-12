import { useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { CommentCategoryFilter } from "@/app/components/profile/comment-category-filter";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { parseAccountPage } from "@/lib/params";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { AccountEmpty } from "@/app/components/profile/account-content";
import { CommentSummaryList } from "@/app/components/profile/comment-summary-list";
import { useIsPostAuthorHidden } from "@/app/components/use-is-post-author-hidden";
import type { MetaFunction } from "react-router";
import { useLoaderData, useParams } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "timeline.feed.kind.comment");
  const name = loaderData?.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title, page: loaderData?.shell ? parseAccountPage(new URLSearchParams(location.search).get("page") ?? undefined) : loaderData?.page }, error, locale);
};

export default function PublicComments() {
  const t = useMessages();
  const values = useLoaderData<typeof loader>();
  useCatalogRevalidation(values.shell, false);
  const { userId } = useParams();
  const hidePosts = useIsPostAuthorHidden()(Number(userId));
  if (values.shell) return null;
  const { page, result, base, kind } = values;
  return (
    <section aria-label={t("timeline.feed.kind.comment")}>
      <CommentCategoryFilter basePath={base} kind={kind} />
      {hidePosts ? null : result.items.length ? (
        <CommentSummaryList items={result.items} />
      ) : (
        <AccountEmpty>{kind ? t("publicProfile.noFilteredComments") : t("publicProfile.noComments")}</AccountEmpty>
      )}
      <PaginationLinks
        basePath={base}
        params={{ kind }}
        page={page}
        pageSize={result.pageSize}
        total={result.total}
      />
    </section>
  );
}
