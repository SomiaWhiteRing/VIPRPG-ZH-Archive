import { requirePagePermission } from "@/app/.server/auth/authorize";
import { searchTagsForAdmin } from "@/app/.server/db/taxonomy-library";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { parseAdminPage, searchParam } from "@/app/.server/admin-list-params";
import type { LoaderFunctionArgs } from "react-router";
import { PAGE_SIZE } from "./page.shared";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const adminUser = await requirePagePermission(
    runtime,
    "/admin/tags",
    "tag.read_private",
  );
  const params = await searchParams;
  const query = searchParam(params.q);
  const namespace = allowed(
    searchParam(params.status),
    ["all", "genre", "theme", "character", "technical", "content", "other"],
    "all",
  );
  const sort = allowed(
    searchParam(params.sort),
    ["default", "name", "works"],
    "default",
  );
  const page = parseAdminPage(params.page);
  const result = await searchTagsForAdmin(runtime, {
    query,
    namespace,
    sort,
    page,
    pageSize: PAGE_SIZE,
  });

  return {
    locale: runtime.uiLocale,
    adminUser: pickPageFields(adminUser, ["id", "status", "permissionKeys"]),
    query,
    namespace,
    sort,
    page,
    result,
  };
}

function allowed<T extends string>(
  value: string,
  values: readonly T[],
  fallback: T,
): T {
  return values.includes(value as T) ? (value as T) : fallback;
}
