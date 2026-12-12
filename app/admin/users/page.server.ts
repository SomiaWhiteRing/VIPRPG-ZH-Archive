import { requirePagePermission } from "@/app/.server/auth/authorize";
import { listRoles, listUserRoleMemberships, listUserPermissionBlocks } from "@/app/.server/db/permissions";
import { searchUsersForAdmin } from "@/app/.server/db/users";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { parseAdminPage, searchParam } from "@/app/.server/admin-list-params";
import { hasPermission, isPermissionKey } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";
import { PAGE_SIZE } from "./page.shared";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);
  const adminUser = await requirePagePermission(runtime, "/admin/users", "user.read");
  const params = await searchParams;
  const query = searchParam(params.q);
  const status = allowed(searchParam(params.status), ["all", "active", "disabled", "deleted"], "all");
  const sort = allowed(searchParam(params.sort), ["default", "oldest", "name"], "default");
  const blocks = allowed(searchParam(params.blocks), ["all", "blocked", "unblocked"], "all");
  const permissionParam = searchParam(params.permission);
  const permission = isPermissionKey(permissionParam) ? permissionParam : undefined;
  const page = parseAdminPage(params.page);
  const roles = await listRoles(runtime);
  const roleId = roles.find((role) => role.kind !== "bootstrap_admin" && String(role.id) === searchParam(params.role))?.id;
  const result = await searchUsersForAdmin(runtime, {
    actor: adminUser, query, status, roleId, permission, blocks, sort, page, pageSize: PAGE_SIZE,
  });
  const memberships = await listUserRoleMemberships(runtime, result.items.map((user) => user.id));
  const permissionBlocks = await listUserPermissionBlocks(runtime, result.items.map((user) => user.id));
  const assignableRoles = roles.filter((role) =>
    role.key !== "user" && role.kind !== "bootstrap_admin" &&
    (role.key !== "admin" || adminUser.isBootstrapAdmin) && role.priority < adminUser.maxRolePriority,
  );
  return {
    canAssignRoles: hasPermission(adminUser, "user.role.assign"),
    canUpdateStatus: hasPermission(adminUser, "user.status.update"),
    canBlockPermissions: adminUser.isBootstrapAdmin,
    query, status, sort, blocks, permission, roleId, page, result, roles,
    memberships, permissionBlocks, assignableRoles,
    locale: runtime.uiLocale,
  };
}

function allowed<T extends string>(value: string, values: readonly T[], fallback: T): T {
  return values.includes(value as T) ? (value as T) : fallback;
}
