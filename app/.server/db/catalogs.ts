import { readValidatedImage } from "@/app/.server/storage/work-images";
import { getD1 } from "@/app/.server/db/d1";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { workReadCondition } from "@/app/.server/db/work-visibility";
import type { AppRuntime } from "@/app/.server/runtime";
import type {
  CatalogDetail,
  CatalogInput,
  CatalogSummary,
} from "@/lib/dto/db/catalogs";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { UiHttpError } from "@/lib/i18n/feedback";
import type { WorkAudience } from "@/lib/work-visibility";

export async function listCatalogs(
  runtime: AppRuntime,
): Promise<CatalogSummary[]> {
  const rows = await getD1(runtime)
    .prepare(
      `${CATALOG_SUMMARY_SELECT} ORDER BY c.updated_at DESC,c.id DESC LIMIT 200`,
    )
    .all<Row>();
  return (rows.results ?? []).map(mapSummary);
}

type CatalogSearch = {
  userId: number;
  query?: string;
  page?: number;
  pageSize?: number;
};

export function searchCatalogsForOwner(runtime: AppRuntime, input: CatalogSearch, mode: "preview"): Promise<CatalogSummary[]>;
export function searchCatalogsForOwner(runtime: AppRuntime, input: CatalogSearch): Promise<{
  items: CatalogSummary[];
  total: number;
  page: number;
  pageSize: number;
}>;
export async function searchCatalogsForOwner(runtime: AppRuntime, input: CatalogSearch, mode?: "preview") {
  const pageSize = Math.max(1, Math.min(100, Math.floor(input.pageSize ?? 20)));
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const database = getD1(runtime);
  const like = `%${(input.query ?? "").trim().replace(/[\\%_]/g, "\\$&")}%`;
  const rowsQuery = database
    .prepare(
      `${CATALOG_SUMMARY_SELECT} AND c.owner_user_id=? AND c.title LIKE ? ESCAPE '\\' ORDER BY c.updated_at DESC,c.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(input.userId, like, pageSize, (page - 1) * pageSize);
  const [rowsResult, countResult] = mode === "preview" ? [await rowsQuery.all()] : await database.batch([
    rowsQuery,
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM catalogs WHERE owner_user_id=? AND status='published' AND title LIKE ? ESCAPE '\\'`,
      )
      .bind(input.userId, like),
  ]);
  const items = ((rowsResult.results ?? []) as Row[]).map(mapSummary);
  if (!countResult) return items;
  return {
    items,
    total: Number(
      (countResult.results?.[0] as { count?: number } | undefined)?.count ?? 0,
    ),
    page,
    pageSize,
  };
}

export async function sampleCatalogsContainingWork(
  runtime: AppRuntime,
  workId: number,
): Promise<CatalogSummary[]> {
  const rows = await getD1(runtime)
    .prepare(
      `${CATALOG_SUMMARY_SELECT}
       AND EXISTS (
         SELECT 1 FROM catalog_items ci
         WHERE ci.catalog_id = c.id AND ci.work_id = ?
       )
       ORDER BY RANDOM() LIMIT 3`,
    )
    .bind(workId)
    .all<Row>();
  return (rows.results ?? []).map(mapSummary);
}

export async function paginateCatalogsContainingWork(
  runtime: AppRuntime,
  workId: number,
  page = 1,
) {
  const pageSize = 20;
  const requestedPage = Number.isSafeInteger(page) && page > 0 ? page : 1;
  const database = getD1(runtime);
  const filter = `AND EXISTS (
    SELECT 1 FROM catalog_items ci
    WHERE ci.catalog_id = c.id AND ci.work_id = ?
  )`;
  const count = await database.prepare(
    `SELECT COUNT(*) AS count FROM catalogs c
     JOIN users u ON u.id = c.owner_user_id
     WHERE c.status = 'published' ${filter}`,
  ).bind(workId).first<{ count: number }>();
  const total = Number(count?.count ?? 0);
  const currentPage = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  const rows = await database.prepare(
    `${CATALOG_SUMMARY_SELECT} ${filter}
     ORDER BY c.id DESC LIMIT ? OFFSET ?`,
  ).bind(workId, pageSize, (currentPage - 1) * pageSize).all<Row>();
  return {
    items: (rows.results ?? []).map(mapSummary),
    total,
    page: currentPage,
    pageSize,
  };
}

export const publishedCatalogsSql = `FROM catalogs c
  JOIN users u ON u.id = c.owner_user_id
  WHERE c.status = 'published'`;
export const catalogSearchSql = "(instr(lower(c.title),lower(?)) > 0 OR instr(lower(c.description),lower(?)) > 0)";

export async function searchCatalogs(
  runtime: AppRuntime,
  query: string,
  limit: number,
  offset: number,
): Promise<CatalogSummary[]> {
  const rows = await getD1(runtime)
    .prepare(
      `${CATALOG_SUMMARY_SELECT} AND ${catalogSearchSql}
       ORDER BY c.updated_at DESC,c.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(query, query, limit, offset)
    .all<Row>();
  return (rows.results ?? []).map(mapSummary);
}

export async function getCatalogById(
  runtime: AppRuntime,
  id: number,
): Promise<CatalogDetail | null> {
  return loadCatalogDetail(runtime, id);
}

export async function createCatalog(
  runtime: AppRuntime,
  input: CatalogInput,
  actor: ArchiveUser,
): Promise<CatalogDetail> {
  assertPermission(actor, "catalog.create");
  const title = requiredTitle(input.title ?? "");
  const db = getD1(runtime);
  const [result] = await db.batch([
    db.prepare(`INSERT INTO catalogs(owner_user_id,title,description) VALUES(?,?,?)`).bind(actor.id, title, clean(input.description)),
    db.prepare(`INSERT INTO timeline_events(user_id,kind,action,event_key,catalog_id)
      SELECT u.id,'catalog','创建了目录','catalog-create:'||c.id,c.id FROM catalogs c JOIN users u ON u.id=c.owner_user_id
      WHERE c.id=last_insert_rowid() AND u.id=? AND u.status='active' AND u.timeline_enabled=1
      AND EXISTS(SELECT 1 FROM json_each(u.timeline_record_kinds) WHERE value='catalog')`).bind(actor.id),
  ]);
  if (!Number.isSafeInteger(result.meta.last_row_id))
    throw new Error("目录未创建");
  const detail = await getCatalogById(runtime, Number(result.meta.last_row_id));
  if (!detail) throw new Error("目录创建后不可读取");
  return detail;
}

export async function updateCatalog(
  runtime: AppRuntime,
  id: number,
  input: CatalogInput,
  actor: ArchiveUser,
): Promise<CatalogDetail> {
  const row = await ownedCatalog(runtime, id, actor, "catalog.update_own");
  const title = requiredTitle(input.title ?? row.title);
  const coverBlobSha256 =
    input.coverBlobSha256 === undefined
      ? row.cover_blob_sha256
      : await requiredCatalogCover(runtime, input.coverBlobSha256);
  const description = input.description === undefined ? row.description : clean(input.description);
  const db = getD1(runtime);
  await db.prepare(`UPDATE catalogs SET title=?,description=?,cover_blob_sha256=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .bind(title, description, coverBlobSha256, id).run();
  return requiredCatalog(runtime, id);
}

export async function assertCatalogUpdateAllowed(
  runtime: AppRuntime,
  id: number,
  actor: ArchiveUser,
): Promise<void> {
  await ownedCatalog(runtime, id, actor, "catalog.update_own");
}

export async function deleteCatalog(
  runtime: AppRuntime,
  id: number,
  actor: ArchiveUser,
): Promise<void> {
  await ownedCatalog(runtime, id, actor, "catalog.delete_own");
  const db = getD1(runtime);
  await db.prepare(`UPDATE catalogs SET status='deleted',updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(id).run();
}

export async function updateCatalogItem(
  runtime: AppRuntime,
  catalogId: number,
  workId: unknown,
  sortOrder: unknown,
  note: unknown,
  actor: ArchiveUser,
): Promise<CatalogDetail> {
  await ownedCatalog(runtime, catalogId, actor, "catalog.reorder_own");
  if (
    typeof workId !== "number" ||
    !Number.isSafeInteger(workId) ||
    workId <= 0
  )
    throw new UiHttpError(400, "catalog.error.itemInvalid");
  if (
    typeof sortOrder !== "number" ||
    !Number.isSafeInteger(sortOrder) ||
    sortOrder < 0
  )
    throw new UiHttpError(400, "catalog.error.itemOrder");
  if (note !== null && note !== undefined && typeof note !== "string")
    throw new UiHttpError(400, "catalog.error.itemNote");
  const database = getD1(runtime);
  const results = await database.batch([
    database
      .prepare(
        `UPDATE catalog_items SET sort_order=?,note=? WHERE catalog_id=? AND work_id=? RETURNING work_id`,
      )
      .bind(sortOrder, clean(note), catalogId, workId),
    database
      .prepare(
        `UPDATE catalogs SET updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND EXISTS (
           SELECT 1 FROM catalog_items WHERE catalog_id=? AND work_id=?
         )`,
      )
      .bind(catalogId, catalogId, workId),
  ]);
  if (results[0].results.length !== 1)
    throw new UiHttpError(404, "catalog.error.itemMissing");
  return requiredCatalog(runtime, catalogId);
}

export async function addCatalogItem(
  runtime: AppRuntime,
  catalogId: number,
  workId: number,
  note: string | null | undefined,
  actor: ArchiveUser,
): Promise<CatalogDetail> {
  await ownedCatalog(runtime, catalogId, actor, "catalog.reorder_own");
  if (!Number.isSafeInteger(workId) || workId <= 0)
    throw new UiHttpError(400, "catalog.error.workInvalid");
  const access = workReadCondition(actor);
  const work = await getD1(runtime)
    .prepare(`SELECT id FROM works w WHERE w.id=? AND ${access.sql} LIMIT 1`)
    .bind(workId, ...access.binds)
    .first<{ id: number }>();
  if (!work) throw new UiHttpError(400, "catalog.error.workUnavailable");
  await getD1(runtime).batch([
    getD1(runtime)
      .prepare(
        `INSERT OR IGNORE INTO catalog_items(catalog_id,work_id,note)
         SELECT ?,w.id,? FROM works w WHERE w.id=? AND ${access.sql}`,
      )
      .bind(catalogId, clean(note), workId, ...access.binds),
    getD1(runtime)
      .prepare(`UPDATE catalogs SET updated_at=CURRENT_TIMESTAMP WHERE id=?`)
      .bind(catalogId),
  ]);
  return requiredCatalog(runtime, catalogId);
}

export async function removeCatalogItem(
  runtime: AppRuntime,
  catalogId: number,
  workId: number,
  actor: ArchiveUser,
): Promise<CatalogDetail> {
  await ownedCatalog(runtime, catalogId, actor, "catalog.reorder_own");
  if (!Number.isSafeInteger(workId) || workId <= 0)
    throw new UiHttpError(400, "catalog.error.workInvalid");
  await getD1(runtime).batch([
    getD1(runtime)
      .prepare(`DELETE FROM catalog_items WHERE catalog_id=? AND work_id=?`)
      .bind(catalogId, workId),
    getD1(runtime)
      .prepare(`UPDATE catalogs SET updated_at=CURRENT_TIMESTAMP WHERE id=?`)
      .bind(catalogId),
  ]);
  return requiredCatalog(runtime, catalogId);
}

async function loadCatalogDetail(
  runtime: AppRuntime,
  id: number,
): Promise<CatalogDetail | null> {
  const viewer = await getCurrentUser(runtime);
  const row = await getD1(runtime)
    .prepare(`${CATALOG_SUMMARY_SELECT} AND c.id=? LIMIT 1`)
    .bind(id)
    .first<Row>();
  if (!row) return null;
  const access = workReadCondition(viewer);
  const items = await getD1(runtime)
    .prepare(
      `SELECT
         ci.work_id,
         w.audience,
         w.original_title,
         w.chinese_title,
         w.original_release_date,
         w.engine_family,
         w.language,
         (
           SELECT ma.blob_sha256
           FROM work_media_assets wma
           JOIN media_assets ma ON ma.id = wma.media_asset_id
           WHERE wma.work_id = w.id AND wma.role='cover'
           ORDER BY wma.sort_order, wma.media_asset_id
           LIMIT 1
         ) AS cover_blob_sha256,
         ci.sort_order,
         ci.note
       FROM catalog_items ci
       JOIN works w ON w.id = ci.work_id
       WHERE ci.catalog_id = ? AND (w.id IN (SELECT id FROM member_works) OR (?=1 AND ${access.sql}))
       ORDER BY ci.sort_order ASC, ci.work_id DESC`,
    )
    .bind(row.id, viewer?.id === row.owner_user_id ? 1 : 0, ...access.binds)
    .all<ItemRow>();
  return {
    ...mapSummary(row),
    ownerProfileShowsCatalogs: row.owner_profile_show_catalogs === 1,
    items: (items.results ?? []).map((item) => ({
      workId: item.work_id,
      audience: item.audience,
      title: item.chinese_title || item.original_title,
      originalTitle: item.original_title,
      chineseTitle: item.chinese_title,
      originalReleaseDate: item.original_release_date,
      engineFamily: item.engine_family,
      language: item.language,
      coverBlobSha256: item.cover_blob_sha256,
      sortOrder: item.sort_order,
      note: item.note,
    })),
  };
}
async function requiredCatalog(
  runtime: AppRuntime,
  id: number,
): Promise<CatalogDetail> {
  const catalog = await getCatalogById(runtime, id);
  if (!catalog) throw new UiHttpError(404, "catalog.error.missing");
  return catalog;
}
async function ownedCatalog(
  runtime: AppRuntime,
  id: number,
  actor: ArchiveUser,
  ownPermission:
    | "catalog.update_own"
    | "catalog.delete_own"
    | "catalog.reorder_own",
): Promise<{
  id: number;
  owner_user_id: number;
  title: string;
  description: string | null;
  cover_blob_sha256: string | null;
}> {
  const row = await getD1(runtime)
    .prepare(
      `SELECT id,owner_user_id,title,description,cover_blob_sha256
       FROM catalogs
       WHERE id=? AND status='published'
       LIMIT 1`,
    )
    .bind(id)
    .first<{
      id: number;
      owner_user_id: number;
      title: string;
      description: string | null;
      cover_blob_sha256: string | null;
    }>();
  if (!row) throw new UiHttpError(404, "catalog.error.missing");
  if (actor.permissionKeys.includes("catalog.manage_any")) return row;
  if (
    !actor.permissionKeys.includes(ownPermission) ||
    row.owner_user_id !== actor.id
  )
    throw new UiHttpError(403, "catalog.error.forbiddenHere");
  return row;
}
function assertPermission(actor: ArchiveUser, key: "catalog.create"): void {
  if (
    !actor.permissionKeys.includes(key) &&
    !actor.permissionKeys.includes("catalog.manage_any")
  )
    throw new UiHttpError(403, "catalog.error.forbidden");
}
function mapSummary(row: Row): CatalogSummary {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    ownerName: row.owner_name,
    title: row.title,
    description: row.description,
    itemCount: row.item_count,
    coverBlobSha256: row.cover_blob_sha256,
    customCoverBlobSha256: row.custom_cover_blob_sha256,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function requiredTitle(value: string): string {
  if (typeof value !== "string")
    throw new UiHttpError(400, "catalog.error.titleType");
  const title = value.trim();
  if (!title) throw new UiHttpError(400, "catalog.error.titleRequired");
  return title.slice(0, 200);
}
async function requiredCatalogCover(
  runtime: AppRuntime,
  value: string,
): Promise<string> {
  const sha256 = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new UiHttpError(400, "catalog.error.coverHash");
  }
  const blob = await getD1(runtime)
    .prepare(
      `SELECT sha256
       FROM blobs
       WHERE sha256=? AND status='active'
       LIMIT 1`,
    )
    .bind(sha256)
    .first<{ sha256: string }>();
  if (!blob) throw new UiHttpError(400, "catalog.error.coverUnavailable");
  await readValidatedImage(runtime, blob.sha256);
  return blob.sha256;
}
function clean(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string")
    throw new UiHttpError(400, "catalog.error.descriptionType");
  const result = value.trim();
  return result || null;
}
type Row = {
  id: number;
  owner_user_id: number;
  owner_name: string;
  owner_profile_show_catalogs: number;
  title: string;
  description: string | null;
  item_count: number;
  cover_blob_sha256: string | null;
  custom_cover_blob_sha256: string | null;
  created_at: string;
  updated_at: string;
};
type ItemRow = {
  work_id: number;
  audience: WorkAudience;
  original_title: string;
  chinese_title: string | null;
  original_release_date: string | null;
  engine_family: string;
  language: string;
  cover_blob_sha256: string | null;
  sort_order: number;
  note: string | null;
};

const CATALOG_SUMMARY_SELECT = `
  SELECT
    c.id,
    c.owner_user_id,
    u.display_name AS owner_name,
    u.profile_show_catalogs AS owner_profile_show_catalogs,
    c.title,
    c.description,
    (
      SELECT COUNT(*)
      FROM catalog_items ci
      JOIN works cw ON cw.id = ci.work_id
      WHERE ci.catalog_id = c.id AND cw.id IN (SELECT id FROM member_works)
    ) AS item_count,
    c.cover_blob_sha256 AS custom_cover_blob_sha256,
    COALESCE(c.cover_blob_sha256, (
      SELECT ma.blob_sha256
      FROM work_media_assets wma
      JOIN media_assets ma ON ma.id = wma.media_asset_id
      WHERE wma.work_id = (
        SELECT first_item.work_id
        FROM catalog_items first_item
        JOIN works first_work ON first_work.id = first_item.work_id
        WHERE first_item.catalog_id = c.id AND first_work.id IN (SELECT id FROM public_works)
        ORDER BY first_item.sort_order ASC, first_item.work_id DESC
        LIMIT 1
      )
        AND wma.role='cover'
      ORDER BY wma.sort_order, wma.media_asset_id
      LIMIT 1
    )) AS cover_blob_sha256,
    c.created_at,
    c.updated_at
  ${publishedCatalogsSql}`;
