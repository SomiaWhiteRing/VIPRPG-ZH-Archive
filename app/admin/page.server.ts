import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getAdminObservability } from "@/app/.server/db/admin-observability";
import { getAdminSummary } from "@/app/.server/db/admin-summary";
import { pickPageFields } from "@/app/.server/page-data";
import { runtimeContext } from "@/app/.server/router-context";
import { hasPermission } from "@/lib/authz/permissions";
import { formatBytes } from "@/lib/format";
import type { LoaderFunctionArgs } from "react-router";
import { translate } from "@/lib/i18n/core";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const adminUser = await requirePagePermission(
    runtime,
    "/admin",
    "system.dashboard.read",
  );
  const [summary, observability] = await Promise.all([
    getAdminSummary(runtime),
    getAdminObservability(runtime),
  ]);
  const canReadAudit = hasPermission(adminUser, "audit.read");
  const canRunMaintenance = hasPermission(adminUser, "system.maintenance.run");

  const metrics = [
    [translate(runtime.uiLocale, "admin.nav.users"), summary.users.toLocaleString(runtime.uiLocale)],
    [translate(runtime.uiLocale, "admin.works.game"), summary.works.toLocaleString(runtime.uiLocale)],
    [translate(runtime.uiLocale, "admin.archives.version"), summary.archiveVersions.toLocaleString(runtime.uiLocale)],
    [translate(runtime.uiLocale, "admin.dashboard.objectStorage"), formatBytes(summary.blobs.sizeBytes)],
    [translate(runtime.uiLocale, "admin.dashboard.shared"), formatBytes(summary.corePacks.sizeBytes)],
    [translate(runtime.uiLocale, "admin.dashboard.importJobs"), summary.importJobs.toLocaleString(runtime.uiLocale)],
  ];

  const importStatus = observability.imports.statusCounts;
  const failedImports = importStatus.find((row) => row.status === "failed");
  const pendingImports = importStatus.filter((row) =>
    [
      "created",
      "preflighted",
      "uploading_source",
      "awaiting_metadata",
      "uploading_metadata",
      "committing",
    ].includes(row.status),
  );
  const totalPending = pendingImports.reduce((acc, row) => acc + row.count, 0);

  return {
    adminUser: pickPageFields(adminUser, [
      "isBootstrapAdmin",
      "id",
      "status",
      "permissionKeys",
    ]),
    observability,
    canReadAudit,
    canRunMaintenance,
    metrics,
    failedImports,
    totalPending,
    locale: runtime.uiLocale,
  };
}
