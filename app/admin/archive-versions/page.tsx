import { AdminListControls } from "@/app/admin/admin-list-controls";
import { ArchiveVersionTable } from "@/app/admin/archive-versions/archive-version-table";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { buttonVariants } from "@/app/components/ui/button";
import { PageHeader } from "@/app/components/ui/page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { useLoaderData } from "react-router";
import { PAGE_SIZE } from "./page.shared";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.archives.title"), translate(locale, "admin.characterIndex.console")], page: loaderData?.page }, error, locale);
};

export default function AdminArchiveVersionsPage() {
  const t = useMessages();
  const { adminUser, query, status, sort, page, result, canAccessTrash } =
    useLoaderData<typeof loader>();
  return (
    <main>
      <PageHeader
        compact
        title={t("admin.archives.title")}
        subtitle={
          canAccessTrash
            ? t("admin.archives.cleanupNote")
            : t("admin.archives.restoreNote")
        }
        actions={
          canAccessTrash ? (
            <Link
              className={buttonVariants({ variant: "outline" })}
              to="/admin/archive-versions/trash"
            >
              {t("admin.archives.viewTrash")}
            </Link>
          ) : null
        }
      />
      <AdminListControls
        action="/admin/archive-versions"
        noun={t("admin.archives.version")}
        query={query}
        sort={sort}
        sortOptions={[
          { value: "default", label: t("admin.works.recent") },
          { value: "size", label: t("admin.archives.capacity") },
        ]}
        status={status}
        statusOptions={[
          { value: "all", label: t("admin.works.all") },
          { value: "published", label: t("upload.own.status.published") },
          { value: "processing", label: t("admin.works.processing") },
          { value: "hidden", label: t("upload.own.status.hidden") },
        ]}
        pageSize={PAGE_SIZE}
        total={result.total}
      />
      <ArchiveVersionTable
        actor={adminUser}
        archiveVersions={result.items}
        mode="active"
      />
      <PaginationLinks
        basePath="/admin/archive-versions"
        page={page}
        pageSize={PAGE_SIZE}
        total={result.total}
        params={{
          q: query || undefined,
          status: status === "all" ? undefined : status,
          sort: sort === "default" ? undefined : sort,
        }}
      />
    </main>
  );
}
