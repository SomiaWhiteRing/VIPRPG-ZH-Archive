import { forumSearchStatements } from "@/app/.server/forum/public-queries";
import type { AppRuntime } from "@/app/.server/runtime";
import { normalizeEntityName } from "@/lib/entity-name";
import { HttpError } from "@/lib/http";
import type { SearchScope } from "@/lib/search";
import { catalogSearchSql, publishedCatalogsSql } from "./catalogs";
import { publicCreatorFilter } from "./creator-library";
import { gameWorksCountStatement } from "./game-library";
import { characterSearchSql } from "./taxonomy-library";
import { combinedTagSearchSql } from "./user-work-tags";
import { listedWorksSource } from "./work-visibility";

export async function searchScopeCounts(runtime: AppRuntime, query: string, scope: SearchScope) {
  const counts: Partial<Record<SearchScope, number>> = {};
  if (!query) return counts;

  const { db } = runtime;
  const creators = publicCreatorFilter(query);
  const statements: Partial<Record<SearchScope, D1PreparedStatement>> = {
    works: gameWorksCountStatement(db, { query, workSource: await listedWorksSource(runtime) }),
    creators: db.prepare(`SELECT COUNT(*) AS count FROM creators c WHERE ${creators.where}`).bind(...creators.binds),
    characters: db.prepare(`SELECT COUNT(*) AS count FROM characters ch WHERE ${characterSearchSql}`).bind(query, query, query),
    tags: db.prepare(`SELECT COUNT(*) AS count FROM tag_usage_stats s WHERE ${combinedTagSearchSql}`).bind(normalizeEntityName(query)),
    catalogs: db.prepare(`SELECT COUNT(*) AS count ${publishedCatalogsSql} AND ${catalogSearchSql}`).bind(query, query),
  };
  if (scope !== "discussions") {
    try {
      statements.discussions = forumSearchStatements(runtime, { query, featured: false, tags: [] }).count;
    } catch (error) {
      if (!(error instanceof HttpError && error.code === "forum_search_length")) throw error;
    }
  }
  const keys = Object.keys(statements) as SearchScope[];
  const rows = await db.batch<{ count: number }>(Object.values(statements));
  keys.forEach((key, index) => { counts[key] = rows[index].results[0].count; });
  return counts;
}
