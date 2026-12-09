import { positiveIdOrNull, stringParam } from "@/lib/params";
import { normalizeEntityName } from "@/lib/entity-name";
import { getTagSource } from "@/lib/user-tags";
import { normalizeReleasePeriod } from "@/lib/release-period";
import { WORK_REFERENCE_DURATIONS } from "@/lib/work-reference-duration";

export const LIBRARY_PAGE_SIZE = 20;

export function libraryQuery(params: Record<string, string | string[] | undefined>, userList = false) {
  const tag = normalizeEntityName(stringParam(params.tag));
  const genre = stringParam(params.genre).trim();
  const tagSource = userList ? "user" as const : getTagSource(stringParam(params.tag_source));
  const engine = stringParam(params.engine) || "all";
  const requestedDuration = stringParam(params.duration);
  const referenceDuration: (typeof WORK_REFERENCE_DURATIONS)[number] | "custom" | "" = WORK_REFERENCE_DURATIONS.find((value) => value === requestedDuration)
    ?? (requestedDuration === "custom" ? "custom" : "");
  const character = positiveIdOrNull(stringParam(params.character));
  const uploader = positiveIdOrNull(stringParam(params.uploader));
  const language = stringParam(params.language);
  const original = stringParam(params.original);
  const release = normalizeReleasePeriod(stringParam(params.release));
  const requestedSort = stringParam(params.sort);
  const sort: "title" | "release" | "views" | "players" | "comments" | "favorites" | "id" =
    requestedSort === "title" || requestedSort === "release" ||
    requestedSort === "views" || requestedSort === "players" || requestedSort === "comments" ||
    requestedSort === "favorites"
      ? requestedSort
      : "id";
  const page = Math.max(
    1,
    Number.parseInt(stringParam(params.page) || "1", 10) || 1,
  );
  const filters = {
    genre: genre || undefined,
    release: release || undefined,
    engine,
    referenceDuration: referenceDuration || undefined,
    tag: tag || undefined,
    tagSource,
    character: character ?? undefined,
    uploader: uploader ?? undefined,
    language: language || undefined,
    isOriginal: original === "1" ? true : original === "0" ? false : undefined,
  };
  const filtered = Boolean(genre || release || engine !== "all" || referenceDuration || character || uploader || language || filters.isOriginal !== undefined);
  const activeParams = {
    genre: genre || undefined,
    release: release || undefined,
    engine: engine !== "all" ? engine : undefined,
    duration: referenceDuration || undefined,
    tag: tag || undefined,
    tag_source: !userList && tagSource !== "all" ? tagSource : undefined,
    character: character ? String(character) : undefined,
    uploader: uploader ? String(uploader) : undefined,
    language: language || undefined,
    original: original || undefined,
    sort: sort !== "id" ? sort : undefined,
  };
  const hasFilters =
    engine !== "all" || Boolean(genre || tag || character || uploader || language || original || release || referenceDuration);

  return { genre, release, engine, referenceDuration, tag, tagSource, character, uploader, language,
    original, sort, page, filters, filtered, activeParams, hasFilters };
}
