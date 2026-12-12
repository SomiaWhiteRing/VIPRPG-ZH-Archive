import { listCombinedTags } from "@/app/.server/db/user-work-tags";
import { loadGameLibrary } from "@/app/.server/game-library-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { normalizeEntityName } from "@/lib/entity-name";
import { stringParam } from "@/lib/params";
import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { preserveUiLocale } from "@/lib/i18n/locale";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return { kind: "shell" as const, locale: runtime.uiLocale };
  const { searchParams } = routeInput(args);
  if (normalizeEntityName(stringParam(searchParams.tag))) {
    return { kind: "works" as const, fillCountIds: undefined, data: await loadGameLibrary(runtime, searchParams), locale: runtime.uiLocale };
  }

  const query = normalizeEntityName(stringParam(searchParams.q));
  if (query) {
    const params = new URLSearchParams({ q: query, scope: "tags" });
    if (searchParams.page) params.set("page", stringParam(searchParams.page));
    const source = new URL(args.request.url);
    const target = preserveUiLocale(new URL(`/search?${params}`, source), source);
    throw redirect(target.pathname + target.search);
  }
  return {
    kind: "tags" as const,
    locale: runtime.uiLocale,
    tags: await listCombinedTags(runtime),
  };
}
