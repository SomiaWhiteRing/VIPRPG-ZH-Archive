import { libraryQuery, LIBRARY_PAGE_SIZE } from "@/lib/library-query";
import { loadCatalogPage } from "./db/public-game-filter-index";
import { countGameWorks, listGameWorks, searchUserWorks } from "@/app/.server/db/game-library";
import { getPublicTagSummary } from "@/app/.server/db/taxonomy-library";
import type { AppRuntime } from "@/app/.server/runtime";
import { listCombinedTags, listUserTags } from "@/app/.server/db/user-work-tags";

export async function loadGameLibrary(
  runtime: AppRuntime,
  params: Record<string, string | string[] | undefined>,
  userList?: { userId: number; kind: "favorite" | "played"; publicOnly?: boolean },
) {
  if (userList) params = { page: params.page, tag: userList.kind === "favorite" ? params.tag : undefined };
  const query = libraryQuery(params, !!userList);
  if (!userList &&
      (new URL(runtime.request.url).pathname.startsWith("/tags") ? runtime.env.CATALOG_TAGS_CLIENT : runtime.env.CATALOG_GAMES_CLIENT) !== "false")
    return loadCatalogPage(runtime, query);
  const { genre, release, engine, referenceDuration, tag, tagSource, character, uploader, language, original, sort, page, filters, activeParams, hasFilters } = query;
  const userWorks = userList
    ? await searchUserWorks(runtime, {
        ...userList,
        tag,
        page,
        pageSize: LIBRARY_PAGE_SIZE,
      })
    : null;
  const [works, total, selectedTag, selectedCharacter, favoriteTags, selectedUploader] =
    await Promise.all([
      userWorks ? Promise.resolve(userWorks.items.map(({ work }) => work)) : listGameWorks(runtime, {
        ...filters,
        sort,
        limit: LIBRARY_PAGE_SIZE,
        offset: (page - 1) * LIBRARY_PAGE_SIZE,
      }),
      userWorks ? Promise.resolve(userWorks.total) : countGameWorks(runtime, filters),
      tag ? tagSource === "all"
        ? listCombinedTags(runtime, { name: tag, limit: 1 }).then((tags) => tags[0] ?? null)
        : tagSource === "user"
        ? (userList
          ? listUserTags(runtime, { name: tag, userId: userList.userId, publicOnly: userList.publicOnly, limit: 1 })
          : listCombinedTags(runtime, { name: tag, source: "user", limit: 1 })).then((tags) => tags[0] ?? null)
        : getPublicTagSummary(runtime, tag)
        : Promise.resolve(null),
      character
        ? runtime.db.prepare("SELECT primary_name AS primaryName,original_name AS originalName FROM characters WHERE id=?").bind(character).first<{ primaryName: string; originalName: string }>()
        : Promise.resolve(null),
      userList?.kind === "favorite" ? listUserTags(runtime, { userId: userList.userId, publicOnly: userList.publicOnly, limit: 60 }) : Promise.resolve([]),
      uploader ? runtime.db.prepare("SELECT display_name AS displayName FROM users WHERE id=? AND status IN ('active','deleted')").bind(uploader).first<{ displayName: string }>() : Promise.resolve(null),
    ]);
  return {
    genre,
    release,
    publicEmpty: false,
    catalogRevision: null as string | null,
    currentYear: new Date().getUTCFullYear(),
    userWorkKind: userList?.kind ?? null,
    occurredTimes: userWorks
      ? Object.fromEntries(userWorks.items.map(({ work, occurredAt }) => [work.id, occurredAt]))
      : null,
    favoriteDetails: userWorks && userList?.kind === "favorite"
      ? Object.fromEntries(userWorks.items.map(({ work, favorite }) => [work.id, favorite]))
      : null,
    engine,
    referenceDuration,
    tag,
    tagSource,
    character,
    uploader,
    uploaderName: selectedUploader?.displayName ?? null,
    language,
    original,
    sort,
    page,
    pageSize: LIBRARY_PAGE_SIZE,
    works,
    total,
    selectedTag,
    selectedCharacter,
    favoriteTags,
    activeParams,
    hasFilters,
  };
}
