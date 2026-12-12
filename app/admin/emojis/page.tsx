import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { PageHeader } from "@/app/components/ui/page-header";
import type { MetaFunction } from "react-router";
import { EmojiAdminPanel } from "./panel";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "emoji.library.defaultTitle"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

export default function AdminEmojiPage() {
  const t = useMessages();
  return (
    <main>
      <PageHeader compact title={t("emoji.library.defaultTitle")} />
      <EmojiAdminPanel />
    </main>
  );
}
