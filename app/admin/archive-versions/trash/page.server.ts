import { requirePagePermission } from "@/app/.server/auth/authorize";
import { listArchiveVersionsForAdmin } from "@/app/.server/db/archive-maintenance";
import { pickPageFields } from "@/app/.server/page-data";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const adminUser = await requirePagePermission(
    runtime,
    "/admin/archive-versions/trash",
    "archive_version.restore",
  );
  const archiveVersions = await listArchiveVersionsForAdmin(
    runtime,
    150,
    "trash",
    adminUser,
  );

  return {
    adminUser: pickPageFields(adminUser, ["id", "status", "permissionKeys"]),
    archiveVersions,
    locale: runtime.uiLocale,
  };
}
