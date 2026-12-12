import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { Showcase } from "@/app/components/profile/showcase";
import { AccountEmpty, AccountSection, AccountWorkGrid } from "@/app/components/profile/account-content";
import { DiscussionList } from "@/app/components/profile/discussion-list";
import { RecentCommentList } from "@/app/components/profile/recent-comment-list";
import { useIsPostAuthorHidden } from "@/app/components/use-is-post-author-hidden";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { CatalogSummaryList } from "@/app/components/profile/catalog-summary-list";
import type { MetaFunction } from "react-router";
import { useLoaderData, useParams } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "publicProfile.title");
  const name = loaderData?.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title }, error, locale);
};

export default function PublicUserPage() {
  const t = useMessages();
  const {
    base,
    showcaseEntries,
    canEditShowcase,
    played,
    favorites,
    catalogs,
    comments,
    discussions,
    hasVisibleSections,
  } = useLoaderData<typeof loader>();
  const { userId } = useParams();
  const hidePosts = useIsPostAuthorHidden()(Number(userId));
  return (
    <div className="grid min-w-0 grid-cols-1 gap-7">
      <Showcase
        key={base}
        entries={showcaseEntries}
        editable={canEditShowcase}
      />
      {played ? (
        <AccountSection href={`${base}/history`} title={t("publicProfile.history")}>
          {played.length ? (
            <AccountWorkGrid items={played} showPlayedAt />
          ) : (
            <AccountEmpty>{t("publicProfile.noHistory")}</AccountEmpty>
          )}
        </AccountSection>
      ) : null}
      {favorites ? (
        <AccountSection href={`${base}/favorites`} title={t("publicProfile.favorites")}>
          {favorites.length ? (
            <AccountWorkGrid items={favorites} />
          ) : (
            <AccountEmpty>{t("publicProfile.noFavorites")}</AccountEmpty>
          )}
        </AccountSection>
      ) : null}
      {catalogs ? (
        <AccountSection href={`${base}/catalogs`} title={t("publicProfile.catalogs")}>
          {catalogs.length ? (
            <CatalogSummaryList items={catalogs} preview />
          ) : (
            <AccountEmpty>{t("publicProfile.noCatalogs")}</AccountEmpty>
          )}
        </AccountSection>
      ) : null}
      {comments && !hidePosts ? (
        <AccountSection href={`${base}/comments`} title={t("publicProfile.comments")}>
          {comments.length ? (
            <RecentCommentList items={comments} />
          ) : (
            <AccountEmpty>{t("publicProfile.noComments")}</AccountEmpty>
          )}
        </AccountSection>
      ) : null}
      {discussions && !hidePosts ? (
        <AccountSection href={`${base}/discussions`} title={t("publicProfile.discussions")}>
          <DiscussionList items={discussions} compact />
        </AccountSection>
      ) : null}
      {!hasVisibleSections ? (
        <AccountEmpty>{t("publicProfile.empty")}</AccountEmpty>
      ) : null}
    </div>
  );
}
