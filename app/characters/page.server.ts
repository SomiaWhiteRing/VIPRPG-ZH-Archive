import { getCurrentUser } from "@/app/.server/auth/current-user";
import { characterIndexStamp, readCharacterIndex } from "@/app/.server/db/character-index";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { CHARACTER_EDIT_PERMISSIONS, CHARACTER_INDEX_PERMISSIONS, hasPermission } from "@/lib/authz/permissions";
import { stringParam } from "@/lib/params";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const params = await searchParams;
  const query = stringParam(params.q).trim();
  const [stamp, currentUser] = await Promise.all([
    characterIndexStamp(runtime),
    getCurrentUser(runtime),
  ]);
  const data = stamp && runtime.clientCharacterIndex === stamp ? null : await readCharacterIndex(runtime);
  const canEdit = CHARACTER_EDIT_PERMISSIONS.some((permission) =>
    hasPermission(currentUser, permission),
  );
  const canEditIndex = CHARACTER_INDEX_PERMISSIONS.some((permission) =>
    hasPermission(currentUser, permission),
  );

  return { locale: runtime.uiLocale, query, data, canEdit, canEditIndex, stamp };
}
