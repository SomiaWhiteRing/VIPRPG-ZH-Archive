import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { ArchiveVersionTable } from "@/app/admin/archive-versions/archive-version-table";
import { BackLink } from "@/app/components/ui/back-link";
import { PageHeader } from "@/app/components/ui/page-header";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.archives.trashTitle"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

export default function AdminArchiveVersionTrashPage() {
  const t = useMessages();
  const { adminUser, archiveVersions } = useLoaderData<typeof loader>();
  return (
    <main>
      <PageHeader
        title={t("admin.archives.trashTitle")}
        subtitle={t("admin.archives.trashSubtitle")}
        actions={
          <BackLink href="/admin/archive-versions" label={t("admin.archives.back")} />
        }
      />

      <ArchiveVersionTable
        actor={adminUser}
        archiveVersions={archiveVersions}
        mode="trash"
      />
    </main>
  );
}
