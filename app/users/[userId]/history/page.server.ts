import { loadGameLibrary } from "@/app/.server/game-library-page";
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
    "history",
  );
  const data = await loadGameLibrary(runtime, searchParams, { userId: user.id, kind: "played" });
  const base = `/users/${user.id}/history`;
  return { locale: runtime.uiLocale, ...data, displayName: user.displayName, base };
}
