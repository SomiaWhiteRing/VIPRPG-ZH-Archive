import { getCurrentUser } from "../auth/current-user";
import { json } from "@/lib/http";
import { cardColumnsSql, mapLibraryRow, workCountsSql, type LibraryRow } from "./game-cards";
import { memoizeRequest, type AppRuntime } from "../runtime";
import { sharedArchivePlayerSql } from "../resources/archive-player";
import { catalogMatches, catalogPage, catalogUsesCounts, mergeMemberCatalog, type CatalogCounts, type CatalogEntry, type LibraryQuery, type PublicCatalog } from "@/lib/public-catalog";

// Size is the only shared Player field used by a library card.
export const catalogRevisionSql = `SELECT '3/' || c.revision || '/' || d.library_revision || '/' || COALESCE(player.size_bytes,-1) AS revision,
  player.size_bytes AS playerSize FROM public_catalog_revision c JOIN public_document_revision d ON d.id=1
  LEFT JOIN (${sharedArchivePlayerSql()}) player ON player.format='exe' AND player.storage_status='ready' WHERE c.id=1`;
const versions = new WeakMap<D1Database, { revision: string; until: number }>();
const catalogs = new WeakMap<D1Database, PublicCatalog>();
const encoded = new WeakMap<PublicCatalog, Uint8Array<ArrayBuffer>>();

export async function catalogRevision(runtime: AppRuntime, afterEdit = false) {
  const window = Math.min(3000, Math.max(0, Number(runtime.env.CATALOG_REVISION_REUSE_MS) || 0));
  const previous = versions.get(runtime.db);
  const now = Date.now();
  if (!afterEdit && window && previous && now < previous.until) return previous.revision;
  const revision = (await runtime.db.withSession("first-primary").prepare(catalogRevisionSql).first<string>("revision"))!;
  if (window) versions.set(runtime.db, { revision, until: now + window });
  return revision;
}

type Row = LibraryRow & { titleOrder: number; original: number; genre_group_id: number | null; duration: string | null };

const memberDeltaSource = "(SELECT * FROM member_works WHERE audience='members')";

type CatalogSource = "public_works" | "member_works" | typeof memberDeltaSource;

export async function buildCatalog(runtime: AppRuntime, scope: CatalogSource, sort?: LibraryQuery["sort"]) {
  const db = runtime.db.withSession("first-primary");
  const cached = scope === "member_works" ? catalogs.get(runtime.db) : undefined;
  // Each statement sees the same D1 batch snapshot. Check the stamp before
  // scanning public rows so a cache miss and a cache hit both take one batch.
  const source = cached
    ? `(SELECT * FROM member_works WHERE audience='members'
        UNION ALL SELECT pw.* FROM (SELECT 1 WHERE (SELECT revision FROM (${catalogRevisionSql}))<>?1) stale
          JOIN public_works pw ON TRUE)`
    : scope;
  const select = (sql: string) => cached ? db.prepare(sql).bind(cached.revision) : db.prepare(sql);
  // A full catalog already has a global title order. Only a delta needs the ID list.
  const titleIdsColumn = scope === memberDeltaSource || (cached && sort === "title")
    ? `,CASE WHEN ${cached ? "?1=v.revision" : "1"} THEN (
        SELECT json_group_array(id) FROM (SELECT id FROM member_works ORDER BY COALESCE(chinese_title,original_title),id DESC)
      ) END AS titleIds` : "";
  const [stampResult, works, characters, uploaders, authors, tags] = await db.batch<Record<string, unknown>>([
    select(`SELECT v.*, (SELECT json_group_object(name,group_id) FROM work_genres
      WHERE group_id IN (SELECT genre_group_id FROM ${source})) AS genres${titleIdsColumn}
      FROM (${catalogRevisionSql}) v`),
    select(`SELECT ${cardColumnsSql(false)},w.is_original AS original,w.genre,w.genre_group_id,
      json_extract(w.extra_json,'$.referenceDuration') AS duration,
      ROW_NUMBER() OVER (ORDER BY COALESCE(w.chinese_title,w.original_title),w.id DESC) AS titleOrder,
      (SELECT url FROM work_external_links WHERE work_id=w.id AND link_type='download_page' ORDER BY id LIMIT 1) AS external_download_url
      FROM ${source} w LEFT JOIN archive_versions av ON av.work_id=w.id AND av.status='published' AND av.is_current=1 ORDER BY w.id DESC`),
    select(`SELECT DISTINCT wc.work_id,wc.character_id AS id,c.primary_name AS name,c.original_name AS originalName
      FROM work_characters wc JOIN ${source} w ON w.id=wc.work_id JOIN characters c ON c.id=wc.character_id WHERE wc.spoiler_level=0`),
    select(`WITH links AS (SELECT wu.user_id AS id,wu.work_id FROM work_uploaders wu JOIN ${source} w ON w.id=wu.work_id
      UNION SELECT av.uploader_id,av.work_id FROM archive_versions av JOIN ${source} w ON w.id=av.work_id
      WHERE av.status='published' AND av.uploader_id IS NOT NULL)
      SELECT links.*,u.display_name AS name FROM links LEFT JOIN users u ON u.id=links.id AND u.status IN ('active','deleted')`),
    select(`SELECT ws.work_id,ws.display_name FROM work_staff ws JOIN creators c ON c.id=ws.creator_id
      JOIN ${source} w ON w.id=ws.work_id WHERE ws.role_key='author' AND c.public_at IS NOT NULL ORDER BY ws.work_id,ws.sort_order,c.name`),
    select(`SELECT t.work_id,t.tag_name AS name,'public' AS source FROM work_tags t JOIN ${source} w ON w.id=t.work_id
      UNION ALL SELECT t.work_id,t.name,'user' FROM counted_user_tags t JOIN ${source} w ON w.id=t.work_id`),
  ]);
  const stamp = stampResult.results[0] as { revision: string; playerSize: number | null; genres: string; titleIds?: string | null };
  const entries = new Map<number, CatalogEntry>();
  for (const row of works.results as Row[]) {
    entries.set(row.id, { card: mapLibraryRow(row, stamp.playerSize, []), titleOrder: row.titleOrder, original: row.original,
      genre: row.genre_group_id, duration: row.duration, publicTags: [], userTags: [], characters: [], uploaders: [] });
  }
  for (const row of authors.results) entries.get(Number(row.work_id))!.card.creators.push({ displayName: String(row.display_name), roleKey: "author" });
  for (const row of tags.results) entries.get(Number(row.work_id))![row.source === "public" ? "publicTags" : "userTags"].push(String(row.name));
  const catalog: PublicCatalog = { revision: stamp.revision, works: [...entries.values()],
    genres: JSON.parse(stamp.genres), characters: {}, characterOriginalNames: {}, uploaders: {} };
  for (const [key, result] of [["characters", characters], ["uploaders", uploaders]] as const) {
    for (const row of result.results) {
      const id = Number(row.id);
      entries.get(Number(row.work_id))![key].push(id);
      if (row.name !== null) catalog[key][id] = String(row.name);
      if (key === "characters") catalog.characterOriginalNames[id] = String(row.originalName);
    }
  }
  const titleIds = stamp.titleIds ? JSON.parse(stamp.titleIds) as number[] : undefined;
  if (cached && cached.revision === stamp.revision)
    return { catalog: mergeMemberCatalog(cached, catalog, titleIds), titleIds };
  if (cached && catalogs.get(runtime.db) === cached) catalogs.delete(runtime.db);
  return { catalog, titleIds };
}

async function publicCatalog(runtime: AppRuntime, revision: string) {
  const cached = catalogs.get(runtime.db);
  if (cached?.revision === revision) return cached;
  const shared = runtime.env.PUBLIC_READ_MODELS;
  const catalog = shared
    ? await shared.getByName("work-catalog").workCatalog(revision)
    : (await buildCatalog(runtime, "public_works")).catalog;
  catalogs.set(runtime.db, catalog);
  return catalog;
}

export async function catalogResponse(runtime: AppRuntime) {
  const revision = await catalogRevision(runtime);
  const headers = new Headers({ "Cache-Control": "private, no-cache, must-revalidate", ETag: `W/"${revision}"` });
  const validators = runtime.request.headers.get("If-None-Match")?.split(",").map(v => v.trim().replace(/^W\//, ""));
  if (validators?.includes(`"${revision}"`) || validators?.includes("*")) return new Response(null, { status: 304, headers });
  const catalog = await publicCatalog(runtime, revision);
  headers.set("ETag", `W/"${catalog.revision}"`);
  let bytes = encoded.get(catalog);
  if (!bytes) {
    bytes = new TextEncoder().encode(JSON.stringify(catalog));
    encoded.set(catalog, bytes);
  }
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(bytes, { headers });
}

export async function publicCatalogCounts(runtime: AppRuntime, ids?: number[]) {
  return readCounts(runtime, "public_works", ids);
}

export async function memberCatalogResponse(runtime: AppRuntime) {
  if (!await getCurrentUser(runtime)) return new Response(null, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const { catalog, titleIds } = await buildCatalog(runtime, memberDeltaSource);
  const counts = await readCounts(runtime, memberDeltaSource, catalog.works.map(work => work.card.id));
  return json({ catalog, titleIds, counts }, { headers: { "Cache-Control": "private, no-store" } });
}

// The snapshot gate and a possible rebuild must see exactly the same counters.
export function liveCatalogCounts(runtime: AppRuntime, initialPlays: Record<number, number>) {
  return memoizeRequest(runtime, "catalog-counts:" + JSON.stringify(initialPlays),
    () => runtime.env.VIEW_STATS.getByName("site").catalogCounts(initialPlays));
}

async function readCounts(runtime: AppRuntime, source: CatalogSource, ids?: number[]): Promise<CatalogCounts> {
  if (ids && !ids.length) return {};
  const db = runtime.db.withSession("first-primary");
  const rows = await db.prepare(`SELECT w.id,${workCountsSql()} FROM ${source} w
    ${ids ? "WHERE w.id IN (SELECT value FROM json_each(?))" : ""}`)
    .bind(...(ids ? [JSON.stringify(ids)] : [])).all<Pick<LibraryRow, "id" | "legacy_player_count" | "comment_count" | "favorite_count">>();
  const counts: CatalogCounts = {};
  for (let start = 0; start < rows.results.length; start += 128) {
    const batch = rows.results.slice(start, start + 128);
    const { views, plays } = await liveCatalogCounts(runtime, Object.fromEntries(batch.map(row => [row.id, row.legacy_player_count])));
    if (runtime.publicCounts) {
      for (const row of batch) {
        const id = row.id;
        runtime.publicCounts.set("work/" + id, { kind: "work", id, count: views[id], fallback: 0 });
        runtime.publicCounts.set("play/" + id, { kind: "play", id, count: plays[id], fallback: row.legacy_player_count });
      }
    }
    for (const row of batch) counts[row.id] = { viewCount: views[row.id], playerCount: plays[row.id],
      commentCount: row.comment_count, favoriteCount: row.favorite_count };
  }
  return counts;
}

export async function loadCatalogPage(runtime: AppRuntime, query: LibraryQuery) {
  const source = await getCurrentUser(runtime) ? "member_works" : "public_works";
  const catalog = source === "public_works" ? await publicCatalog(runtime, await catalogRevision(runtime))
    : (await buildCatalog(runtime, source, query.sort)).catalog;
  const matches = catalogMatches(catalog, query);
  if (catalogUsesCounts(query.sort)) {
    const counts = await readCounts(runtime, source, matches.map(work => work.card.id));
    return catalogPage(catalog, matches.filter(work => counts[work.card.id]), query, counts);
  }
  const page = catalogPage(catalog, matches, query);
  const counts = await readCounts(runtime, source, page.works.map(work => work.id));
  page.works = page.works.filter(work => counts[work.id]).map(work => ({ ...work, ...counts[work.id] }));
  return page;
}
