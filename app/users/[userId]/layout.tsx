import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { UserAvatar } from "@/app/components/ui/user-avatar";
import { UserFollowControls } from "@/app/components/timeline/user-follow-controls";
import { AccountSection } from "@/app/components/profile/account-content";
import { FriendSection } from "@/app/components/profile/friend-section";
import { TimelineWorkspace } from "@/app/components/timeline/timeline-workspace";
import { hasProfileOverviewSections } from "@/lib/user-profile";
import { DetailPageLayout } from "@/app/components/ui/detail-page-layout";
import { PageContainer } from "@/app/components/ui/page-container";
import type { MetaFunction, ShouldRevalidateFunction } from "react-router";
import { matchPath, Outlet, useLoaderData } from "react-router";
import { PublicProfileNavigation } from "./public-profile-navigation";
import { overviewPath } from "./layout.shared";
import type { loader } from "./layout.server";

// The parent route stays matched when changing profile sections.
export const shouldRevalidate: ShouldRevalidateFunction = ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
  Boolean(matchPath(overviewPath, currentUrl.pathname)) !== Boolean(matchPath(overviewPath, nextUrl.pathname)) || defaultShouldRevalidate;

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "publicProfile.title");
  const name = loaderData?.shell ? loaderData.displayName : loaderData?.user.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title }, error, locale);
};

export default function PublicUserLayout() {
  const t = useMessages();
  const result = useLoaderData<typeof loader>();
  if (result.shell) return <Outlet />;
  const { user, viewerId, canMessage, followSummary, friends, timelineItems, isOverview, blockSettings, interactionRestrictions } = result;
  const hasSidebar = isOverview && hasProfileOverviewSections(user.profileVisibility);
  const timelineSection = timelineItems !== null ? <AccountSection href={`/users/${user.id}/timeline`} title={t("timeline.settings.title")} divided={false}>
    <TimelineWorkspace page={{ items: timelineItems, nextCursor: null }} viewerId={viewerId} settings={null} basePath={`/users/${user.id}/timeline`} profile showAuthor={false} readOnlyInteractions expandReplies={false} />
  </AccountSection> : null;
  const children = isOverview && !hasSidebar ? timelineSection : <Outlet />;
  const friendsHref = `/users/${user.id}/connections?view=following`;
  const overviewContent = <div className="grid min-w-0 grid-cols-1 gap-7">
    {children}
    {friends ? <div className={hasSidebar ? "min-[981px]:hidden" : undefined}>
      <FriendSection href={friendsHref} users={friends.items} />
    </div> : null}
  </div>;
  return (
    <PageContainer className={hasSidebar ? undefined : "w-full max-w-5xl px-4 sm:px-6"}>
      <div className="grid min-w-0 grid-cols-1 gap-6">
        <header className="flex items-start gap-4">
          <UserAvatar
            userId={user.id}
            avatarBlobSha256={user.avatarBlobSha256}
            className="size-20"
            displayName={user.displayName}
            size={80}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="m-0 min-w-0 truncate text-2xl font-extrabold" title={user.displayName}>
                {user.displayName}
              </h1>
              <span className="shrink-0 whitespace-nowrap text-xs text-muted">
                UID：{user.id}
              </span>
              {viewerId !== null && viewerId !== user.id && followSummary?.isFollowing ? <span className="shrink-0 whitespace-nowrap text-sm text-accent">/{t("publicProfile.friend")}</span> : null}
            </div>
            {user.profileVisibility.bio ? (
              <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm text-muted">
                {user.bio || t("publicProfile.noBio")}
              </p>
            ) : null}
            <UserFollowControls key={`${user.id}:${viewerId}`} userId={user.id} displayName={user.displayName} viewerId={viewerId} summary={followSummary} canMessage={canMessage} blockSettings={blockSettings} interactionRestrictions={interactionRestrictions} avatarBlobSha256={user.avatarBlobSha256} />
          </div>
        </header>
        <PublicProfileNavigation userId={user.id} visibility={user.profileVisibility} />
        {hasSidebar ? <DetailPageLayout
          compactSidebar
          stretchSidebar
          sidebarLabel={t("publicProfile.sidebar")}
          main={overviewContent}
          sidebar={<div className="hidden min-w-0 gap-7 min-[981px]:grid min-[981px]:h-full min-[981px]:content-start">
            {timelineSection}
            {friends ? <FriendSection href={friendsHref} users={friends.items} divided={false} /> : null}
          </div>}
        /> : overviewContent}
      </div>
    </PageContainer>
  );
}
