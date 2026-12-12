import { AdminListControls } from "@/app/admin/admin-list-controls";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageHeader } from "@/app/components/ui/page-header";
import { StatusBadge } from "@/app/components/ui/status-badge";
import { TableWrap } from "@/app/components/ui/table-wrap";
import { formatBytes, formatDate } from "@/lib/format";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { importTaskStatusLabel } from "@/lib/labels";
import type { MetaFunction } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { useLoaderData } from "react-router";
import { STATUSES } from "./page.shared";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.imports.title"), translate(locale, "admin.characterIndex.console")], page: loaderData?.page }, error, locale);
};

export default function AdminImportJobsPage() {
  const t = useMessages();
  const locale = useUiLocale();
  const { page, status, result } = useLoaderData<typeof loader>();
  return (
    <main>
      <PageHeader
        compact
        subtitle={t("admin.imports.subtitle")}
        title={t("admin.imports.title")}
      />
      <AdminListControls action="/admin/import-jobs" noun={t("admin.imports.task")} status={status}
        statusLabel={t("admin.imports.status")} statusOptions={STATUSES.map((value) => ({ value, label: value === "all" ? t("admin.works.all") : importTaskStatusLabel(value, locale) }))} total={result.total} pageSize={result.pageSize} />
      {result.items.length ? (
        <TableWrap compact label={t("admin.imports.title")} minWidth={900}>
          <thead>
            <tr>
              <th>{t("admin.imports.task")}</th>
              <th>{t("admin.list.status")}</th>
              <th>{t("admin.works.game")}</th>
              <th>{t("work.sidebar.uploader")}</th>
              <th>{t("admin.imports.files")}</th>
              <th>{t("admin.characterList.updated")}</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((job) => (
              <tr key={job.id}>
                <td>
                  <Link className="admin-cell-title" to={`/admin/import-jobs/${job.id}`}>
                    #{job.id} {job.sourceName || t("admin.imports.unknown")}
                  </Link>
                </td>
                <td>
                  <StatusBadge kind="import-task" value={job.status} />
                </td>
                <td>
                  {job.workId ? (
                    <Link to={`/admin/works/${job.workId}`}>
                      {job.workTitle || `#${job.workId}`}
                    </Link>
                  ) : (
                    t("admin.imports.unlinked")
                  )}
                </td>
                <td>{job.uploaderName || t("play.diagnostic.unknown")}</td>
                <td>
                  {job.fileCount.toLocaleString(locale)} ({formatBytes(job.sourceSizeBytes || 0)})
                </td>
                <td className="whitespace-nowrap text-xs text-muted tabular-nums">{formatDate(job.updatedAt, { locale })}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      ) : (
        <EmptyState title={t("admin.imports.empty")} />
      )}
      <PaginationLinks
        basePath="/admin/import-jobs"
        page={page}
        pageSize={result.pageSize}
        params={{ status: status === "all" ? undefined : status }}
        total={result.total}
      />
    </main>
  );
}
