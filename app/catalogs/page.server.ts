import { getCurrentUser } from "@/app/.server/auth/current-user";
import { listCatalogs } from "@/app/.server/db/catalogs";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const catalogs = await listCatalogs(runtime);
  const user = await getCurrentUser(runtime);

  return { locale: runtime.uiLocale, catalogs, isLoggedIn: !!user };
}
