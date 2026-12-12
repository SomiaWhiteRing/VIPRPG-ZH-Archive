import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getArchiveVersionForAdminEdit } from "@/app/.server/db/game-library";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const archiveVersionId = parsePageId((await params).archiveVersionId);
  const adminUser = await requirePagePermission(
    runtime,
    `/admin/archive-versions/${archiveVersionId}`,
    "archive_version.update",
  );
  const archiveVersion = await getArchiveVersionForAdminEdit(
    runtime,
    archiveVersionId,
  );
  if (!archiveVersion) throwNotFound();

  return {
    adminUser: pickPageFields(adminUser, ["id", "status", "permissionKeys"]),
    archiveVersion,
    locale: runtime.uiLocale,
  };
}
