import { requireAccountUser } from "@/app/.server/auth/account-user";
import { listUnavailableFavorites } from "@/app/.server/db/user-work-tags";
import { loadGameLibrary } from "@/app/.server/game-library-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);
  const url = new URL(args.request.url);
  const user = await requireAccountUser(runtime, `/me/favorites${url.search}`);
  const unavailable = await listUnavailableFavorites(runtime, user.id, Number(url.searchParams.get("unavailablePage") ?? 1));
  const unavailablePageUrl = (page: number) => {
    const params = new URLSearchParams(url.search);
    params.set("unavailablePage", String(page));
    return `/me/favorites?${params}`;
  };
  return {
    ...await loadGameLibrary(runtime, searchParams, { userId: user.id, kind: "favorite", publicOnly: false }), currentUserId: user.id,
    locale: runtime.uiLocale,
    unavailable,
    unavailablePrevious: unavailable.page > 1 ? unavailablePageUrl(unavailable.page - 1) : null,
    unavailableNext: unavailable.page * unavailable.pageSize < unavailable.total ? unavailablePageUrl(unavailable.page + 1) : null,
  };
}
