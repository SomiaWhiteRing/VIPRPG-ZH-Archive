import { translate } from "@/lib/i18n/core";
import { useLoaderData, type MetaFunction } from "react-router";
import { FriendConnections } from "@/app/components/profile/friend-connections";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, loaderData?.view === "followers" ? "friends.followers" : "friends.title");
  return pageMetaDescriptors({ title: loaderData?.displayName ? [loaderData.displayName, title] : title }, error, locale);
};

export default function UserConnectionsPage() {
  const { userId, displayName, isSelf, view, page, hasCursor } = useLoaderData<typeof loader>();
  return <FriendConnections basePath={`/users/${userId}/connections`} displayName={displayName} isSelf={isSelf} view={view} page={page} hasCursor={hasCursor} />;
}

export { TimelineError as ErrorBoundary } from "@/app/components/timeline/timeline-error";
