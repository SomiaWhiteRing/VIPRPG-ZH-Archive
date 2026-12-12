import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { hasPermission } from "@/lib/authz/permissions";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const user = await requireAccountUser(runtime, "/me/profile");
  const params = await searchParams;

  return {
    locale: runtime.uiLocale,
    user: pickPageFields(user, [
      "displayName",
      "bio",
      "avatarBlobSha256",
      "email",
      "isBootstrapAdmin",
    ]),
    canRename: hasPermission(user, "user.rename_own"),
    params,
  };
}
