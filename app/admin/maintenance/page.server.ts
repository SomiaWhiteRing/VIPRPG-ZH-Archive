import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getAdminObservability } from "@/app/.server/db/admin-observability";
import { runtimeContext } from "@/app/.server/router-context";
import { runGcDryRun } from "@/app/.server/storage/admin-storage-checks";
import { hasPermission } from "@/lib/authz/permissions";
import { formatBytes } from "@/lib/format";
import type { LoaderFunctionArgs } from "react-router";
import { translate } from "@/lib/i18n/core";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const adminUser = await requirePagePermission(
    runtime,
    "/admin/maintenance",
    "system.maintenance.run",
  );
  const canRunFinalCleanup = hasPermission(adminUser, "storage.gc.sweep");

  const [observability, gcDryRun] = await Promise.all([
    getAdminObservability(runtime),
    runGcDryRun(runtime, { sampleLimit: 5 }),
  ]);

  const locale = runtime.uiLocale;
  const downloadMetrics: Array<[string, string]> = [
    [translate(locale, "admin.maintenance.full"), observability.downloads.fullDownloadCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.range"), observability.downloads.rangeDownloadCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.unclassifiedSuccess"), observability.downloads.unclassifiedDownloadCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.cacheHit"), observability.downloads.cacheHitCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.cacheMiss"), observability.downloads.cacheMissCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.interrupted"), observability.downloads.interruptedCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.serverError"), observability.downloads.serverFailureCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.historicalError"), observability.downloads.unclassifiedFailureCount.toLocaleString(locale)],
    [translate(locale, "admin.maintenance.r2Reads"), observability.downloads.totalR2GetCount.toLocaleString(locale)],
    [
      translate(locale, "admin.maintenance.savedReads"),
      observability.downloads.estimatedR2GetSavedByCache.toLocaleString(locale),
    ],
    [translate(locale, "admin.maintenance.bytes"), formatBytes(observability.downloads.totalBytesServed)],
  ];

  const gcMetrics: Array<[string, string]> = [
    [
      translate(locale, "admin.maintenance.tools"),
      `${gcDryRun.toolArtifacts.eligibleCount.toLocaleString(locale)} / ${formatBytes(gcDryRun.toolArtifacts.eligibleSizeBytes)}`,
    ],
    [
      translate(locale, "admin.maintenance.archives"),
      translate(locale, "admin.maintenance.archiveSizes", { snapshots: gcDryRun.archiveVersions.eligibleCount, files: gcDryRun.archiveVersions.eligibleFileCount, size: formatBytes(gcDryRun.archiveVersions.eligibleSizeBytes) }),
    ],
    [
      translate(locale, "admin.maintenance.blobs"),
      `${gcDryRun.blobs.eligibleCount.toLocaleString(locale)} / ${formatBytes(gcDryRun.blobs.eligibleSizeBytes)}`,
    ],
    [
      translate(locale, "admin.maintenance.trashBlobs"),
      `${gcDryRun.blobs.deletedOnlyReferenceCount.toLocaleString(locale)} / ${formatBytes(gcDryRun.blobs.deletedOnlyReferenceSizeBytes)}`,
    ],
    [
      translate(locale, "admin.maintenance.packs"),
      `${gcDryRun.corePacks.eligibleCount.toLocaleString(locale)} / ${formatBytes(gcDryRun.corePacks.eligibleSizeBytes)}`,
    ],
    [
      translate(locale, "admin.maintenance.trashPacks"),
      `${gcDryRun.corePacks.deletedOnlyReferenceCount.toLocaleString(locale)} / ${formatBytes(gcDryRun.corePacks.deletedOnlyReferenceSizeBytes)}`,
    ],
  ];

  return {
    canRunFinalCleanup, gcDryRun, downloadMetrics, gcMetrics, locale,
    downloadFailures: observability.downloads.recentFailures,
  };
}
