import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { FriendConnections } from "@/app/components/profile/friend-connections";
import { AccountPageHeader } from "@/app/me/account-page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { useLoaderData, type MetaFunction } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "friends.title"), translate(locale, "header.me")] }, error, locale);
};

export default function AccountConnectionsPage() {
  const t = useMessages();
  const { displayName, view, page, hasCursor } = useLoaderData<typeof loader>();
  return <div className="grid min-w-0 grid-cols-1 gap-5">
    <div><AccountPageHeader parentTitle={t("header.me")} title={t("friends.title")} /></div>
    <FriendConnections basePath="/me/connections" displayName={displayName} isSelf view={view} page={page} hasCursor={hasCursor} />
  </div>;
}
