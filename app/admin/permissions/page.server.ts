import { requireBootstrapAdminPage } from "@/app/.server/auth/authorize";
import { listPermissions, listRoles } from "@/app/.server/db/permissions";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  await requireBootstrapAdminPage(runtime, "/admin/permissions");
  const [roles, permissions] = await Promise.all([
    listRoles(runtime),
    listPermissions(),
  ]);

  return { roles, permissions, locale: runtime.uiLocale };
}
