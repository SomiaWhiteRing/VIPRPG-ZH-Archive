import { loadGameLibrary } from "@/app/.server/game-library-page";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { listFavoriteWorkIds } from "@/app/.server/db/user-work-tags";
import { requirePublicProfileSection } from "@/app/.server/public-user";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params, searchParams } = routeInput(args);
  const user = await requirePublicProfileSection(runtime, params.userId, "favorites");
  const data = await loadGameLibrary(runtime, searchParams, { userId: user.id, kind: "favorite" });
  const viewer = await getCurrentUser(runtime);
  const favoriteWorkIds = viewer ? await listFavoriteWorkIds(runtime, viewer.id, data.works.map((work) => work.id)) : [];
  return { locale: runtime.uiLocale, ...data, ownerUserId: user.id, displayName: user.displayName, base: `/users/${user.id}/favorites`, currentUserId: viewer?.id ?? null, favoriteWorkIds };
}
