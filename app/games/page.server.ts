import { loadGameLibrary } from "@/app/.server/game-library-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const url = new URL(args.request.url);
  if (url.searchParams.get("tag")?.trim() || url.searchParams.has("tag_source")) {
    throw redirect(`/tags${url.search}`);
  }
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return { data: null, locale: runtime.uiLocale, fillCountIds: undefined };
  const { searchParams } = routeInput(args);
  return { data: await loadGameLibrary(runtime, searchParams), locale: runtime.uiLocale, fillCountIds: undefined };
}
