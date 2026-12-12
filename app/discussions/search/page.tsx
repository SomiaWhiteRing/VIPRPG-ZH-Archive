import { translate } from "@/lib/i18n/core";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";

export const meta: MetaFunction = ({ error, location, matches }) => {
  const locale = pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: translate(locale, "forum.search") }, error, locale);
};

export default function DiscussionSearchPage() {
  return null;
}

export { default as ErrorBoundary } from "@/app/discussions/error";
