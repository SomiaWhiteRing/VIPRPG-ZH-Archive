import { parseAccountPage } from "@/app/.server/auth/account-user";
import { searchCatalogsForOwner } from "@/app/.server/db/catalogs";
import { requirePublicProfileSection } from "@/app/.server/public-user";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params, searchParams } = routeInput(args);
  const user = await requirePublicProfileSection(
    runtime,
    (await params).userId,
    "catalogs",
  );
  const page = parseAccountPage((await searchParams).page);
  const result = await searchCatalogsForOwner(runtime, {
    userId: user.id,
    page,
    pageSize: 20,
  });
  const base = `/users/${user.id}/catalogs`;
  return { locale: runtime.uiLocale, displayName: user.displayName, page, result, base };
}
