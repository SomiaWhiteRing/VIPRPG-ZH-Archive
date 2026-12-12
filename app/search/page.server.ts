import { searchCatalogs } from "@/app/.server/db/catalogs";
import { readCharacterCounts } from "@/app/.server/db/character-index";
import { listPublicCreators } from "@/app/.server/db/creator-library";
import { searchScopeCounts } from "@/app/.server/db/search-counts";
import { searchGameWorks } from "@/app/.server/db/game-library";
import { searchPublicCharacters } from "@/app/.server/db/taxonomy-library";
import { listCombinedTags } from "@/app/.server/db/user-work-tags";
import { loadDiscussionSearch } from "@/app/.server/forum/search-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { AppRuntime } from "@/app/.server/runtime";
import { stringParam } from "@/lib/params";
import { getSearchScope, type SearchScope } from "@/lib/search";
import type { LoaderFunctionArgs } from "react-router";

const DIRECTORY_PAGE_SIZE = 20;

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const params = await searchParams;
  const query = stringParam(params.q).trim();
  const [scope] = getSearchScope(stringParam(params.scope));
  const requestedPage = Number.parseInt(stringParam(params.page), 10);
  const page = Number.isSafeInteger(requestedPage * DIRECTORY_PAGE_SIZE) && requestedPage > 0 ? requestedPage : 1;
  const [counts, result, directory, discussions] = await Promise.all([
    searchScopeCounts(runtime, query, scope),
    query && scope === "works" ? searchGameWorks(runtime, { query, page }) : null,
    query && scope !== "works" && scope !== "discussions"
      ? listDirectory(runtime, scope, query, page)
      : null,
    scope === "discussions" ? loadDiscussionSearch(runtime, { params }) : null,
  ]);
  if (query && discussions && !discussions.error) counts.discussions = discussions.result.total;
  return {
    counts,
    discussions,
    query,
    scope,
    page: result?.page ?? page,
    locale: runtime.uiLocale,
    result,
    directory,
  };
}

async function listDirectory(
  runtime: AppRuntime,
  scope: Exclude<SearchScope, "works" | "discussions">,
  query: string,
  page: number,
) {
  const pageSize = DIRECTORY_PAGE_SIZE;
  const input = { query, limit: pageSize, offset: (page - 1) * pageSize };
  if (scope === "tags") return { scope, pageSize, items: await listCombinedTags(runtime, input) };
  if (scope === "catalogs") return { scope, pageSize, items: await searchCatalogs(runtime, query, pageSize, input.offset) };
  if (scope === "creators") return { scope, pageSize, items: await listPublicCreators(runtime, input) };

  const characters = await searchPublicCharacters(runtime, input);
  const { commentCounts, materialCounts } = await readCharacterCounts(runtime, characters.map((item) => item.id));
  const items = characters.map((item) => ({
    id: item.id,
    primaryName: item.primaryName,
    originalName: item.originalName,
    portrait: item.defaultPortrait,
    description: item.description,
    workCount: item.workCount,
    commentCount: commentCounts.get(item.id) ?? 0,
    materialCount: materialCounts.get(item.id) ?? 0,
  }));
  return { scope, items, pageSize };
}
