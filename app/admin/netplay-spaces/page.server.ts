import { type LoaderFunctionArgs } from "react-router";
import { requirePagePermission } from "@/app/.server/auth/authorize";
import { listNetplayServers, listNetplaySpaces } from "@/app/.server/db/netplay-spaces";
import { runtimeContext } from "@/app/.server/router-context";
import { isAdministrator } from "@/lib/authz/roles";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await requirePagePermission(runtime, "/admin/netplay-spaces", "system.maintenance.run");
  const [spaces, servers] = await Promise.all([listNetplaySpaces(runtime), listNetplayServers(runtime)]);
  return { spaces, servers, canReadMatches: isAdministrator(user), locale: runtime.uiLocale };
}
