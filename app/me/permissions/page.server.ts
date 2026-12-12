import { requireAccountUser } from "@/app/.server/auth/account-user";
import { listAccountRoleOptions } from "@/app/.server/db/permissions";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await requireAccountUser(runtime, "/me/permissions");
  return { locale: runtime.uiLocale, roles: await listAccountRoleOptions(runtime, user) };
}
