import type { GameLibrarySummary } from "./dto/db/game-library";
import { LIBRARY_PAGE_SIZE, type libraryQuery } from "./library-query";
import { tagNameKey } from "./user-tags";
import { WORK_REFERENCE_DURATIONS } from "./work-reference-duration";

export type LibraryQuery = ReturnType<typeof libraryQuery>;
type WorkCounts = Pick<GameLibrarySummary, "viewCount" | "playerCount" | "favoriteCount" | "commentCount">;
export type CatalogCounts = Record<number, WorkCounts>;
const emptyCounts: WorkCounts = { viewCount: 0, playerCount: 0, favoriteCount: 0, commentCount: 0 };
export type CatalogEntry = {
  card: Omit<GameLibrarySummary, keyof WorkCounts>;
  titleOrder: number;
  original: number;
  genre: number | null;
  duration: string | null;
  characters: number[];
  uploaders: number[];
  publicTags: string[];
  userTags: string[];
};
export type PublicCatalog = {
  revision: string;
  works: CatalogEntry[];
  genres: Record<string, number>;
  characters: Record<number, string>;
  characterOriginalNames: Record<number, string>;
  uploaders: Record<number, string>;
};

const hotFields = { views: "viewCount", players: "playerCount", comments: "commentCount", favorites: "favoriteCount" } as const;

// Only join projections from the same revision. Never mutate a cached public entry.
export function mergeMemberCatalog(base: PublicCatalog, delta: PublicCatalog, titleIds?: number[], counts?: CatalogCounts): PublicCatalog {
  if (!delta.works.length) return base;
  const order = titleIds && new Map(titleIds.map((id, index) => [id, index]));
  const works = [...base.works, ...delta.works.filter(work => !counts || counts[work.card.id])];
  works.sort((a, b) => b.card.id - a.card.id);
  return {
    revision: base.revision,
    works: order ? works.map(work => ({ ...work, titleOrder: order.get(work.card.id)! })) : works,
    genres: { ...base.genres, ...delta.genres },
    characters: { ...base.characters, ...delta.characters },
    characterOriginalNames: { ...base.characterOriginalNames, ...delta.characterOriginalNames },
    uploaders: { ...base.uploaders, ...delta.uploaders },
  };
}

export function catalogMatches(catalog: PublicCatalog, query: LibraryQuery) {
  const { filters } = query;
  const tag = tagNameKey(query.tag);
  return catalog.works.filter(work =>
    (!tag || (query.tagSource !== "user" && work.publicTags.some(name => tagNameKey(name) === tag)) ||
      (query.tagSource !== "public" && work.userTags.some(name => tagNameKey(name) === tag))) &&
    (!filters.genre || work.genre === catalog.genres[filters.genre]) &&
    (filters.engine === "all" || work.card.engineFamily === filters.engine) &&
    (!filters.language || work.card.language === filters.language) &&
    (filters.isOriginal === undefined || work.original === Number(filters.isOriginal)) &&
    (!filters.release || work.card.originalReleaseDate === filters.release || work.card.originalReleaseDate?.startsWith(filters.release + "-")) &&
    (!filters.referenceDuration || (filters.referenceDuration === "custom"
      ? !!work.duration && !WORK_REFERENCE_DURATIONS.some(value => value === work.duration)
      : work.duration === filters.referenceDuration)) &&
    (!filters.character || work.characters.includes(filters.character)) &&
    (!filters.uploader || work.uploaders.includes(filters.uploader))
  );
}

export function catalogUsesCounts(sort: LibraryQuery["sort"]): sort is keyof typeof hotFields {
  return Object.hasOwn(hotFields, sort);
}

export function catalogPage(catalog: PublicCatalog, matches: CatalogEntry[], query: LibraryQuery, counts?: CatalogCounts) {
  const { sort, page, tag, tagSource, character, uploader, filtered, filters, ...options } = query;
  if (sort === "title") matches.sort((a, b) => a.titleOrder - b.titleOrder);
  if (sort === "release") matches.sort((a, b) => {
    const left = a.card.originalReleaseDate, right = b.card.originalReleaseDate;
    return left === right ? b.card.id - a.card.id : left === null || (right !== null && left < right) ? 1 : -1;
  });
  if (counts && catalogUsesCounts(sort)) {
    const field = hotFields[sort];
    matches.sort((a, b) => (counts[b.card.id]?.[field] ?? 0) - (counts[a.card.id]?.[field] ?? 0) || b.card.id - a.card.id);
  }
  const offset = (page - 1) * LIBRARY_PAGE_SIZE;
  const works = matches.slice(offset, offset + LIBRARY_PAGE_SIZE).map(({ card }) => ({ ...card, ...(counts?.[card.id] ?? emptyCounts) }));
  const key = tagNameKey(tag);
  const names = tag ? catalog.works.flatMap(work => tagSource === "user" ? work.userTags : work.publicTags) : [];
  const selected = names.find(name => tagNameKey(name) === key) ?? (tagSource === "all" && tag
    ? catalog.works.flatMap(work => work.userTags).find(name => tagNameKey(name) === key) : undefined);
  return { ...options, sort, page, tag, tagSource, character, uploader, works, total: matches.length, pageSize: LIBRARY_PAGE_SIZE,
    selectedTag: selected ? { name: selected } : null,
    selectedCharacter: character && catalog.characters[character] ? {
      primaryName: catalog.characters[character], originalName: catalog.characterOriginalNames[character],
    } : null,
    uploaderName: uploader ? catalog.uploaders[uploader] ?? null : null,
    catalogRevision: catalog.revision, publicEmpty: !matches.length && (filtered || !!filters.tag),
    currentYear: new Date().getUTCFullYear(), userWorkKind: null, occurredTimes: null, favoriteDetails: null, favoriteTags: [] };
}
