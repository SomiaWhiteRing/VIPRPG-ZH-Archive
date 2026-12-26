import { getCurrentUser } from "../auth/current-user";
import { json } from "@/lib/http";
import { cardColumnsSql, mapLibraryRow, workCountsSql, type LibraryRow } from "./game-cards";
import { memoizeRequest, type AppRuntime } from "../runtime";
import { sharedArchivePlayerSql } from "../resources/archive-player";
import { catalogMatches, catalogPage, catalogUsesCounts, mergeMemberCatalog, type CatalogCounts, type LibraryQuery, type PublicCatalog } from "@/lib/public-catalog";

// Size is the only shared Player field used by a library card.
export const catalogRevisionSql = `SELECT '3/' || c.revision || '/' || d.library_revision || '/' || COALESCE(player.size_bytes,-1) AS revision,
  player.size_bytes AS playerSize FROM public_catalog_revision c JOIN public_document_revision d ON d.id=1
  LEFT JOIN (${sharedArchivePlayerSql()}) player ON player.format='exe' AND player.storage_status='ready' WHERE c.id=1`;
const versions = new WeakMap<D1Database, { revision: string; until: number }>();
const catalogs = new WeakMap<D1Database, PublicCatalog>();
const encoded = new WeakMap<PublicCatalog, Uint8Array<ArrayBuffer>>();
// Only common card metadata can cross authenticated requests. Counts are live.
type MemberSnapshot = {
  revision: string;
  page?: { catalog: PublicCatalog; titleReady: boolean };
  delta?: { catalog: PublicCatalog; titleIds: number[] };
};
const members = new WeakMap<D1Database, MemberSnapshot>();

export async function catalogRevision(runtime: AppRuntime, forceFresh = false) {
  const window = Math.min(3000, Math.max(0, Number(runtime.env.CATALOG_REVISION_REUSE_MS) || 0));
  const previous = versions.get(runtime.db);
  const now = Date.now();
  if (!forceFresh && window && previous && now < previous.until) return previous.revision;
  const revision = (await runtime.db.withSession("first-primary").prepare(catalogRevisionSql).first<string>("revision"))!;
  if (members.get(runtime.db)?.revision !== revision) members.delete(runtime.db);
  if (window) versions.set(runtime.db, { revision, until: now + window });
  return revision;
}

type Row = LibraryRow & {
  titleOrder: number; original: number; genre_group_id: number | null; duration: string | null;
  characters: string; uploaders: string; authors: string; publicTags: string; userTags: string;
};

const memberDeltaSource = "(SELECT * FROM member_works WHERE audience='members')";

type CatalogSource = "public_works" | "member_works" | typeof memberDeltaSource;

export async function buildCatalog(runtime: AppRuntime, scope: CatalogSource, sort?: LibraryQuery["sort"]) {
  if (scope === "public_works") return readCatalogRows(runtime, scope);
  const cached = scope === "member_works" ? catalogs.get(runtime.db) : undefined;
  const previous = members.get(runtime.db);
  if (previous) {
    const { page, delta } = previous;
    const full = scope === "member_works" && page && (sort !== "title" || page.titleReady);
    const canUseDelta = delta && (scope === memberDeltaSource || cached?.revision === previous.revision);
    // Never use the public revision reuse window to authorize member reuse.
    if ((full || canUseDelta) && previous.revision === await catalogRevision(runtime, true)) {
      if (full) return { catalog: page.catalog, titleIds: undefined };
      if (delta && scope === memberDeltaSource) return delta;
      if (delta && cached) {
        const catalog = mergeMemberCatalog(cached, delta.catalog, delta.titleIds);
        previous.page = { catalog, titleReady: true };
        return { catalog, titleIds: delta.titleIds };
      }
    }
  }
  const { catalog, titleIds } = await readCatalogRows(runtime, scope, cached, sort);
  const state: MemberSnapshot = previous?.revision === catalog.revision ? previous : { revision: catalog.revision };
  members.set(runtime.db, state);
  if (titleIds) state.delta = { catalog, titleIds };
  if (scope === memberDeltaSource) return { catalog, titleIds };

  const merge = cached?.revision === catalog.revision;
  const full = merge ? mergeMemberCatalog(cached, catalog, titleIds) : catalog;
  state.page = { catalog: full, titleReady: !merge || !!titleIds || !catalog.works.length };
  if (cached && !merge && catalogs.get(runtime.db) === cached) catalogs.delete(runtime.db);
  return { catalog: full, titleIds };
}

async function readCatalogRows(runtime: AppRuntime, scope: CatalogSource, cached?: PublicCatalog, sort?: LibraryQuery["sort"]) {
  const db = runtime.db.withSession("first-primary");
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
  // Project each relation by work ID. Joining independent one-to-many sets
  // together would multiply rows. Keep the generation check in the same batch.
  const [stampResult, works] = await db.batch<Record<string, unknown>>([
    select(`SELECT v.*, (SELECT json_group_object(name,group_id) FROM work_genres
      WHERE group_id IN (SELECT genre_group_id FROM ${source})) AS genres${titleIdsColumn}
      FROM (${catalogRevisionSql}) v`),
    select(`SELECT ${cardColumnsSql(false)},w.is_original AS original,w.genre,w.genre_group_id,
      json_extract(w.extra_json,'$.referenceDuration') AS duration,
      ROW_NUMBER() OVER (ORDER BY COALESCE(w.chinese_title,w.original_title),w.id DESC) AS titleOrder,
      (SELECT url FROM work_external_links WHERE work_id=w.id AND link_type='download_page' ORDER BY id LIMIT 1) AS external_download_url,
      (SELECT json_group_array(DISTINCT json_array(c.id,c.primary_name,c.original_name))
        FROM work_characters wc JOIN characters c ON c.id=wc.character_id
        WHERE wc.work_id=w.id AND wc.spoiler_level=0) AS characters,
      (SELECT json_group_array(json_array(links.id,u.display_name)) FROM (
        SELECT user_id AS id FROM work_uploaders WHERE work_id=w.id
        UNION SELECT uploader_id FROM archive_versions WHERE work_id=w.id AND status='published' AND uploader_id IS NOT NULL
      ) links LEFT JOIN users u ON u.id=links.id AND u.status IN ('active','deleted')) AS uploaders,
      (SELECT json_group_array(ws.display_name ORDER BY ws.sort_order,c.name)
        FROM work_staff ws JOIN creators c ON c.id=ws.creator_id
        WHERE ws.work_id=w.id AND ws.role_key='author' AND c.public_at IS NOT NULL) AS authors,
      (SELECT json_group_array(tag_name) FROM work_tags WHERE work_id=w.id) AS publicTags,
      (SELECT json_group_array(name) FROM counted_user_tags WHERE work_id=w.id) AS userTags
      FROM ${source} w LEFT JOIN archive_versions av ON av.work_id=w.id AND av.status='published' AND av.is_current=1 ORDER BY w.id DESC`),
  ]);
  const stamp = stampResult.results[0] as { revision: string; playerSize: number | null; genres: string; titleIds?: string | null };
  const catalog: PublicCatalog = { revision: stamp.revision, works: [],
    genres: JSON.parse(stamp.genres), characters: {}, characterOriginalNames: {}, uploaders: {} };
  for (const row of works.results as Row[]) {
    const authors = JSON.parse(row.authors) as string[];
    const characters = JSON.parse(row.characters) as [number, string, string][];
    const uploaders = JSON.parse(row.uploaders) as [number, string | null][];
    for (const [id, name, original] of characters) {
      catalog.characters[id] = name;
      catalog.characterOriginalNames[id] = original;
    }
    for (const [id, name] of uploaders) if (name !== null) catalog.uploaders[id] = name;
    catalog.works.push({
      card: mapLibraryRow(row, stamp.playerSize, authors.map(displayName => ({ displayName, roleKey: "author" }))),
      titleOrder: row.titleOrder, original: row.original, genre: row.genre_group_id, duration: row.duration,
      publicTags: JSON.parse(row.publicTags), userTags: JSON.parse(row.userTags),
      characters: characters.map(([id]) => id), uploaders: uploaders.map(([id]) => id),
    });
  }
  const titleIds = stamp.titleIds ? JSON.parse(stamp.titleIds) as number[] : undefined;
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
  // Start with the requested IDs so a single page doesn't scan every published work.
  const from = ids ? `json_each(?) requested CROSS JOIN ${source} w ON w.id=requested.value` : `${source} w`;
  const rows = await db.prepare(`SELECT w.id,${workCountsSql()} FROM ${from}`)
    .bind(...(ids ? [JSON.stringify([...new Set(ids)])] : [])).all<Pick<LibraryRow, "id" | "legacy_player_count" | "comment_count" | "favorite_count">>();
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
