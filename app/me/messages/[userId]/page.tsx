import { translate } from "@/lib/i18n/core";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { MessageThread } from "../thread";
import type { PageLayoutHandle } from "@/app/components/use-page-layout";
import type { loader } from "./page.server";

export const handle = {
  androidLayout: { hideBackToTop: true, accountLayout: "standalone" },
} satisfies PageLayoutHandle;

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "account.nav.messages");
  return pageMetaDescriptors({ title: loaderData?.initial.peer.displayName ? [loaderData.initial.peer.displayName, title] : title }, error, locale);
};

export default function MessagePage() {
  const { viewerId, initial, interactionRestrictions } = useLoaderData<typeof loader>();
  return <MessageThread key={`${viewerId}:${initial.peer.id}`} viewerId={viewerId} initial={initial} interactionRestrictions={interactionRestrictions} />;
}
