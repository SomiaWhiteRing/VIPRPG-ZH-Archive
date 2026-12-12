import { requireAnyPagePermission } from "@/app/.server/auth/authorize";
import { readCharacterIndex } from "@/app/.server/db/character-index";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { CHARACTER_INDEX_PERMISSIONS } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const user = await requireAnyPagePermission(
    runtime,
    "/admin/characters/index",
    ["character.admin.read", ...CHARACTER_INDEX_PERMISSIONS],
  );
  const params = await searchParams;
  const renderData0 = await readCharacterIndex(runtime);

  return {
    user: pickPageFields(user, ["permissionKeys"]),
    params,
    locale: runtime.uiLocale,
    renderData0,
  };
}
