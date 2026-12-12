import { listRootComments } from "@/app/.server/db/work-community";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { getCatalogById, searchCatalogsForOwner } from "@/app/.server/db/catalogs";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { hasPermission } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const id = parsePositiveId((await params).id, "catalog id");
  const [catalog, currentUser] = await Promise.all([
    getCatalogById(runtime, id),
    getCurrentUser(runtime),
  ]);
  if (!catalog) throwNotFound();

  const [ownerCatalogs, comments, commentCount] = await Promise.all([
    searchCatalogsForOwner(runtime, { userId: catalog.ownerUserId, pageSize: 6 }),
    listRootComments(runtime, { kind: "catalog", id }, currentUser?.id ?? null, null),
    runtime.db.prepare("SELECT COUNT(*) AS count FROM published_comments WHERE catalog_id=?")
      .bind(id).first<{ count: number }>(),
  ]);
  const otherCatalogs = ownerCatalogs.items
    .filter((item) => item.id !== catalog.id)
    .slice(0, 5);
  const canManageAny = Boolean(
    currentUser && hasPermission(currentUser, "catalog.manage_any"),
  );
  const ownsCatalog = Boolean(
    currentUser && catalog.ownerUserId === currentUser.id,
  );
  const canEditSummary =
    canManageAny ||
    Boolean(ownsCatalog && hasPermission(currentUser, "catalog.update_own"));
  const canDelete =
    canManageAny ||
    Boolean(ownsCatalog && hasPermission(currentUser, "catalog.delete_own"));
  const canEditItems =
    canManageAny ||
    Boolean(ownsCatalog && hasPermission(currentUser, "catalog.reorder_own"));

  return {
    locale: runtime.uiLocale,
    catalog,
    currentUser: pickPageFields(currentUser, ["id"]),
    otherCatalogs,
    comments,
    commentCount: commentCount?.count ?? 0,
    canEditSummary,
    canDelete,
    canEditItems,
  };
}
