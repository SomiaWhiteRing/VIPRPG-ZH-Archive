import { requirePagePermission } from "@/app/.server/auth/authorize";
import { searchArchiveVersionsForAdmin } from "@/app/.server/db/archive-maintenance";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { parseAdminPage, searchParam } from "@/app/.server/admin-list-params";
import { hasPermission } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";
import { PAGE_SIZE } from "./page.shared";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const adminUser = await requirePagePermission(
    runtime,
    "/admin/archive-versions",
    "archive_version.read_private",
  );
  const params = await searchParams;
  const query = searchParam(params.q);
  const status = allowed(
    searchParam(params.status),
    ["all", "published", "processing", "hidden"],
    "all",
  );
  const sort = allowed(
    searchParam(params.sort),
    ["default", "size"],
    "default",
  );
  const page = parseAdminPage(params.page);
  const result = await searchArchiveVersionsForAdmin(runtime, {
    actor: adminUser,
    filter: "active",
    query,
    status,
    sort,
    page,
    pageSize: PAGE_SIZE,
  });
  const canAccessTrash = hasPermission(adminUser, "archive_version.restore");

  return {
    adminUser: pickPageFields(adminUser, ["id", "status", "permissionKeys"]),
    query,
    status,
    sort,
    page,
    locale: runtime.uiLocale,
    result,
    canAccessTrash,
  };
}

function allowed<T extends string>(
  value: string,
  values: readonly T[],
  fallback: T,
): T {
  return values.includes(value as T) ? (value as T) : fallback;
}
