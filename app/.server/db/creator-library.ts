import { getD1 } from "@/app/.server/db/d1";
import { creatorHasListedWorkSql, listedCreatorSql } from "@/app/.server/db/creator-visibility";
import { getCreditWorkFilters, type CreditCondition } from "@/app/.server/db/work-credit-filters";
import type { CreditFilters } from "@/lib/work-credit-filters";
import { workCreditOrder } from "@/app/.server/db/work-credit-order";
import type { WorkCreditSort } from "@/lib/params";
import { auditedEntityBatch, creatorAuditSnapshot } from "@/app/.server/db/entity-audit";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { normalizeCreatorLinks, parseCreatorLinks, type CreatorLink } from "@/lib/creator-links";
import type { AppRuntime } from "@/app/.server/runtime";
import type { CreatorSuggestion } from "@/lib/creator-names";
import { creatorNameKey } from "@/lib/creator-names";
import type {
  AdminCreatorEdit,
  CreatorWorkCredit,
  PublicCreatorDetail,
  PublicCreatorListItem,
  PublicCreatorSummary,
} from "@/lib/dto/db/creator-library";
import { normalizeEntityName } from "@/lib/entity-name";
import { HttpError } from "@/lib/http";
import { translate } from "@/lib/i18n/core";
import type { WorkAudience } from "@/lib/work-visibility";

type CreatorRow = {
  id: number;
  name: string;
  avatar_blob_sha256: string | null;
  links_json: string;
  extra_json: string;
  created_at?: string;
  updated_at?: string;
  work_credit_count: number;
  latest_work_credit_at: string | null;
};
type CreditRow = {
  work_id: number;
  audience: WorkAudience;
  work_title: string;
  work_original_title: string;
  display_name: string;
  role_key: string;
  role_label: string | null;
  notes: string | null;
  author_name: string;
  original_release_date: string | null;
  engine_family: string;
  language: string;
  cover_blob_sha256: string | null;
  status: string;
};

export async function listPublicCreators(
  runtime: AppRuntime,
  input: { query: string; limit: number; offset: number },
) {
  const { where, binds } = publicCreatorFilter(input.query);
  const rows = await getD1(runtime)
    .prepare(
      `${summarySql()} FROM creators c WHERE ${where}
       ORDER BY latest_work_credit_at DESC,c.name ASC,c.id ASC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, input.limit, input.offset)
    .all<CreatorRow>();
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    avatarBlobSha256: row.avatar_blob_sha256,
    bio: bio(row.extra_json),
    workCreditCount: row.work_credit_count,
  }));
}

export async function browsePublicCreators(
  runtime: AppRuntime,
  input: {
    query?: string;
    sort: "name" | "works";
    page: number;
    pageSize: number;
  },
): Promise<{
  items: PublicCreatorListItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const database = getD1(runtime);
  const { where, binds } = publicCreatorFilter(input.query);
  const count = await database
    .prepare(`SELECT COUNT(*) AS total FROM creators c WHERE ${where}`)
    .bind(...binds)
    .first<{ total: number }>();
  const total = Number(count?.total ?? 0);
  const pageSize = limitValue(input.pageSize, 50);
  const page = limitValue(input.page, Math.max(1, Math.ceil(total / pageSize)));
  if (!total) return { items: [], total, page, pageSize };

  const order = input.sort === "works" ? "work_credit_count DESC," : "";
  const rows = await database
    .prepare(
      `${summarySql(false)} FROM creators c WHERE ${where}
       ORDER BY ${order} c.name COLLATE NOCASE ASC,c.id ASC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, pageSize, (page - 1) * pageSize)
    .all<CreatorRow>();
  const items = (rows.results ?? []).map(
    (row): PublicCreatorListItem => ({
      id: row.id,
      name: row.name,
      avatarBlobSha256: row.avatar_blob_sha256,
      bio: bio(row.extra_json),
      workCreditCount: row.work_credit_count,
      aliases: [],
    }),
  );
  if (!items.length) return { items, total, page, pageSize };

  const ids = items.map((item) => item.id);
  const placeholders = ids.map(() => "?").join(",");
  const aliasesResult = await database
    .prepare(
      `SELECT creator_id,name FROM creator_aliases WHERE creator_id IN (${placeholders})
       ORDER BY creator_id,CASE WHEN instr(lower(name),lower(?)) > 0 THEN 0 ELSE 1 END,name COLLATE NOCASE,name`,
    )
    .bind(...ids, input.query?.trim() ?? "")
    .all<{ creator_id: number; name: string }>();
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const alias of aliasesResult.results ?? []) {
    byId.get(alias.creator_id)?.aliases.push(alias.name);
  }
  return { items, total, page, pageSize };
}

export function publicCreatorFilter(query?: string): { where: string; binds: string[] } {
  const where = [listedCreatorSql("c")];
  const binds: string[] = [];
  const q = query?.trim();
  if (q) {
    where.push(
      "(instr(lower(c.name),lower(?)) > 0 OR EXISTS(SELECT 1 FROM creator_aliases ca WHERE ca.creator_id=c.id AND instr(lower(ca.name),lower(?)) > 0))",
    );
    binds.push(q, q);
  }
  return { where: where.join(" AND "), binds };
}

async function creatorProfile(runtime: AppRuntime, id: number, publicOnly: boolean) {
  const db = getD1(runtime);
  const [profile, aliases] = await db.batch([
    db.prepare(`SELECT c.id,c.name,c.avatar_blob_sha256,c.links_json,c.extra_json,c.created_at,c.updated_at,
        credits.work_credit_count,credits.latest_work_credit_at
      FROM creators c CROSS JOIN (
        SELECT COUNT(DISTINCT ws.work_id) AS work_credit_count,
          MAX(COALESCE(w.original_release_date,w.published_at,w.created_at)) AS latest_work_credit_at
        FROM work_staff ws CROSS JOIN member_works w ON w.id=ws.work_id
        WHERE ws.creator_id=?
      ) credits WHERE c.id=?${publicOnly ? " AND c.public_at IS NOT NULL" : ""}`).bind(id, id),
    db.prepare("SELECT name FROM creator_aliases WHERE creator_id=? ORDER BY name").bind(id),
  ]);
  return {
    row: profile.results[0] as CreatorRow | undefined,
    aliases: (aliases.results as { name: string }[]).map(alias => alias.name),
  };
}

export async function getPublicCreatorDetail(
  runtime: AppRuntime,
  id: number,
  includeWorkCredits = true,
): Promise<PublicCreatorDetail | null> {
  const { row, aliases } = await creatorProfile(runtime, id, true);
  if (!row) return null;
  runtime.memo.set(`public-target:creator:${row.id}`, true);
  return {
    ...mapSummary(row),
    aliases,
    workCredits: includeWorkCredits && row.work_credit_count ? await listCredits(runtime, row.id, false) : [],
  };
}

export async function browsePublicCreatorWorks(
  runtime: AppRuntime,
  id: number,
  input: { page: number; pageSize: number; sort?: WorkCreditSort; filters?: CreditFilters },
) {
  const creator = await getPublicCreatorDetail(runtime, id, false);
  if (!creator) return null;
  const index = input.filters && await getCreditWorkFilters(getD1(runtime), "creator", id, input.filters, creator.workCreditCount);
  const total = index?.total ?? creator.workCreditCount;
  const pageSize = limitValue(input.pageSize, 50);
  const page = limitValue(input.page, Math.max(1, Math.ceil(total / pageSize)));
  const credits = total ? await listCredits(runtime, id, false, { page, pageSize, sort: input.sort ?? "upload", condition: index?.condition }) : [];
  const grouped = new Map<number, CreatorWorkCredit & { credits: CreatorWorkCredit[] }>();
  for (const credit of credits) {
    const current = grouped.get(credit.workId);
    if (current) current.credits.push(credit);
    else grouped.set(credit.workId, { ...credit, credits: [credit] });
  }
  return { creator, items: [...grouped.values()], facets: index?.facets ?? {}, total, page, pageSize };
}
export async function listCreatorSuggestions(
  runtime: AppRuntime,
  scope: "public" | "admin",
): Promise<CreatorSuggestion[]> {
  const database = getD1(runtime);
  const [creatorsResult, aliasesResult] = await database.batch([
    database.prepare(
      `SELECT c.id,c.name,
        (SELECT COUNT(DISTINCT ws.work_id) FROM work_staff ws WHERE ws.creator_id=c.id) AS work_count
       FROM creators c
       ${scope === "public" ? `WHERE ${creatorHasListedWorkSql("c.id")}` : ""}
       ORDER BY work_count DESC,c.name ASC
       LIMIT 2000`,
    ),
    database.prepare(
      `SELECT creator_id,name FROM creator_aliases ORDER BY creator_id,name`,
    ),
  ]);
  const rows = (creatorsResult.results ?? []) as Array<{
    id: number;
    name: string;
    work_count: number;
  }>;
  const suggestions = new Map<number, CreatorSuggestion>();
  for (const row of rows) {
    suggestions.set(row.id, {
      id: row.id,
      name: row.name,
      aliases: [],
      workCount: row.work_count,
    });
  }
  for (const row of (aliasesResult.results ?? []) as Array<{
    creator_id: number;
    name: string;
  }>) {
    suggestions.get(row.creator_id)?.aliases.push({ name: row.name });
  }
  return [...suggestions.values()];
}
export async function searchCreatorsForAdmin(
  runtime: AppRuntime,
  input: {
    query?: string;
    sort?: "default" | "name" | "works";
    page?: number;
    pageSize?: number;
  },
): Promise<{
  items: PublicCreatorSummary[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const pageSize = limitValue(input.pageSize ?? 50, 100);
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const binds: Array<string | number> = [];
  const clauses: string[] = [];
  if (input.query?.trim()) {
    const value = `%${input.query.trim()}%`;
    clauses.push(
      "(c.name LIKE ? OR EXISTS(SELECT 1 FROM creator_aliases ca WHERE ca.creator_id=c.id AND ca.name LIKE ?))",
    );
    binds.push(value, value);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const order =
    input.sort === "name"
      ? "c.name ASC,c.id DESC"
      : input.sort === "works"
        ? "work_credit_count DESC,c.id DESC"
        : "c.updated_at DESC,c.id DESC";
  const database = getD1(runtime);
  const [rowsResult, countResult] = await database.batch([
    database
      .prepare(
        `${summarySql()} FROM creators c ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .bind(...binds, pageSize, (page - 1) * pageSize),
    database
      .prepare(`SELECT COUNT(*) AS count FROM creators c ${where}`)
      .bind(...binds),
  ]);
  return {
    items: ((rowsResult.results ?? []) as CreatorRow[]).map(mapSummary),
    total: Number(
      (countResult.results?.[0] as { count?: number } | undefined)?.count ?? 0,
    ),
    page,
    pageSize,
  };
}
export async function getCreatorForAdminEdit(
  runtime: AppRuntime,
  id: number,
): Promise<AdminCreatorEdit | null> {
  const { row, aliases } = await creatorProfile(runtime, id, false);
  if (!row || !row.created_at || !row.updated_at) return null;
  return {
    ...mapSummary(row),
    aliases,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    extra: parseExtra(row.extra_json),
    adminWorkCredits: await listCredits(runtime, id, true),
  };
}
export async function updateCreatorForAdmin(
  runtime: AppRuntime,
  input: {
    creatorId: number;
    name: string;
    links: CreatorLink[];
    bio: string | null;
    aliases: string[];
    avatarBlobSha256?: string | null;
  },
  actor: ArchiveUser,
): Promise<AdminCreatorEdit> {
  const name = normalizeEntityName(input.name);
  if (!name) throw new Error("作者名不能为空");
  const identityKeys = new Set([creatorNameKey(name)]);
  const aliases = uniqueNames(input.aliases).filter(
    (alias) => !identityKeys.has(creatorNameKey(alias)),
  );
  const existing = await getCreatorForAdminEdit(runtime, input.creatorId);
  if (!existing) throw new Error("作者不存在");
  const extra = { ...existing.extra };
  if (input.bio?.trim()) extra.bio = input.bio.trim();
  else delete extra.bio;
  const links = normalizeCreatorLinks(input.links);
  const database = getD1(runtime);
  try {
    await auditedEntityBatch(database, [
      database
        .prepare(`DELETE FROM creator_aliases WHERE creator_id=?`)
        .bind(input.creatorId),
      database
        .prepare(
          `UPDATE creators
           SET name=?,name_key=CASE
             WHEN EXISTS(SELECT 1 FROM creator_aliases WHERE name_key=? AND creator_id<>?) THEN NULL
             ELSE ? END,links_json=?,extra_json=?,avatar_blob_sha256=CASE WHEN ? THEN ? ELSE avatar_blob_sha256 END,
             updated_at=CURRENT_TIMESTAMP
           WHERE id=?`,
        )
        .bind(
          name,
          creatorNameKey(name),
          input.creatorId,
          creatorNameKey(name),
          JSON.stringify(links),
          JSON.stringify(extra),
          input.avatarBlobSha256 !== undefined ? 1 : 0,
          input.avatarBlobSha256 ?? null,
          input.creatorId,
        ),
      ...aliases.map((alias) =>
        database
          .prepare(
            `INSERT INTO creator_aliases(creator_id,name,name_key,source)
             VALUES(?,?,CASE
               WHEN EXISTS(SELECT 1 FROM creators WHERE name_key=? AND id<>?) THEN NULL
               ELSE ? END,'admin')`,
          )
          .bind(
            input.creatorId,
            alias,
            creatorNameKey(alias),
            input.creatorId,
            creatorNameKey(alias),
          ),
      ),
    ], { actor, eventType: "admin_creator_update", targets: [{ type: "creator", id: input.creatorId }],
      snapshot: creatorAuditSnapshot(input.creatorId), permission: "creator.metadata.update_any", source: "admin" });
  } catch (error) {
    if (isCreatorIdentityConstraintError(error)) {
      throw new HttpError(
        409,
        translate(runtime.uiLocale, "admin.creators.nameConflict"),
        "creator_name_conflict",
      );
    }
    throw error;
  }
  const updated = await getCreatorForAdminEdit(runtime, input.creatorId);
  if (!updated) throw new Error("作者更新后不可读取");
  return updated;
}

export async function updateCreatorAvatar(
  runtime: AppRuntime,
  creatorId: number,
  avatarBlobSha256: string | null,
  actor: ArchiveUser,
): Promise<void> {
  const database = getD1(runtime);
  const [result] = await auditedEntityBatch(database, [database
    .prepare(
      `UPDATE creators
       SET avatar_blob_sha256=?,updated_at=CURRENT_TIMESTAMP
       WHERE id=? RETURNING id`,
    )
    .bind(avatarBlobSha256, creatorId)], {
      actor, eventType: avatarBlobSha256 ? "admin_creator_avatar_update" : "admin_creator_avatar_delete",
      targets: [{ type: "creator", id: creatorId }], snapshot: creatorAuditSnapshot(creatorId),
      permission: "creator.metadata.update_any", source: "admin",
    });
  if (result.results.length !== 1) throw new HttpError(404, "作者不存在");
}

export function parseCreatorEditForm(
  form: FormData,
): Parameters<typeof updateCreatorForAdmin>[1] {
  const id = Number.parseInt(String(form.get("creator_id") ?? ""), 10);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new Error("Invalid creator id");
  return {
    creatorId: id,
    name: String(form.get("name") ?? ""),
    links: parseCreatorLinks(String(form.get("links_json") ?? "")),
    bio: clean(form.get("bio")),
    aliases: lines(form.get("aliases")),
  };
}
async function listCredits(
  runtime: AppRuntime,
  id: number,
  includeNonPublic: boolean,
  pagination?: { page: number; pageSize: number; sort: WorkCreditSort; condition?: CreditCondition },
): Promise<CreatorWorkCredit[]> {
  const order = workCreditOrder[pagination?.sort ?? "release"];
  const source = includeNonPublic ? "works" : "member_works";
  const rows = await getD1(runtime)
    .prepare(
      `SELECT w.id AS work_id,w.audience,
          COALESCE(w.chinese_title, w.original_title) AS work_title,
          w.original_title AS work_original_title,
          ws.display_name,
          ws.role_key,
          ws.role_label,
          ws.notes,
          w.original_release_date,
          w.engine_family,
          w.language,
          COALESCE((SELECT group_concat(author_name,'、') FROM (
            SELECT trim(staff.display_name) AS author_name
            FROM work_staff staff JOIN creators author ON author.id=staff.creator_id
            WHERE staff.work_id=w.id AND staff.role_key='author' AND trim(staff.display_name)<>''
            ORDER BY staff.sort_order,author.name
          )),'') AS author_name,
          (
            SELECT ma.blob_sha256
            FROM work_media_assets wma
            JOIN media_assets ma ON ma.id=wma.media_asset_id
            WHERE wma.work_id=w.id AND wma.role='cover'
            ORDER BY wma.sort_order
            LIMIT 1
          ) AS cover_blob_sha256,
          w.status
       FROM work_staff ws
       CROSS JOIN ${pagination ? "works" : source} w ON w.id = ws.work_id
       WHERE ws.creator_id = ?
         ${pagination ? `AND w.id IN (
           SELECT w.id FROM (SELECT DISTINCT work_id FROM work_staff WHERE creator_id=?) credit
           CROSS JOIN ${source} w ON w.id=credit.work_id
           WHERE 1=1${pagination.condition?.sql ?? ""}
           ORDER BY ${order}
           LIMIT ? OFFSET ?
         )` : ""}
       ORDER BY ${order},ws.sort_order ASC,ws.role_key ASC`,
    )
    .bind(id, ...(pagination ? [id, ...(pagination.condition?.binds ?? []), pagination.pageSize, (pagination.page - 1) * pagination.pageSize] : []))
    .all<CreditRow>();
  return (rows.results ?? []).map((row) => ({
    workId: row.work_id,
    audience: row.audience,
    workTitle: row.work_title,
    workOriginalTitle: row.work_original_title,
    displayName: row.display_name,
    roleKey: row.role_key,
    roleLabel: row.role_label,
    notes: row.notes,
    authorName: row.author_name,
    originalReleaseDate: row.original_release_date,
    engineFamily: row.engine_family,
    language: row.language,
    coverBlobSha256: row.cover_blob_sha256,
    status: row.status,
  }));
}
function summarySql(includeLatest = true): string {
  return `
    SELECT
      c.id,
      c.name,
      c.avatar_blob_sha256,
      c.links_json,
      c.extra_json,
      (
        SELECT COUNT(DISTINCT ws.work_id)
        FROM work_staff ws
        JOIN member_works w ON w.id = ws.work_id
        WHERE ws.creator_id = c.id
      ) AS work_credit_count,
      ${includeLatest ? `(
        SELECT MAX(COALESCE(w.original_release_date, w.published_at, w.created_at))
        FROM work_staff ws
        JOIN member_works w ON w.id = ws.work_id
        WHERE ws.creator_id = c.id
      )` : "NULL"} AS latest_work_credit_at`;
}
function mapSummary(row: CreatorRow): PublicCreatorSummary {
  return {
    id: row.id,
    name: row.name,
    avatarBlobSha256: row.avatar_blob_sha256,
    links: parseCreatorLinks(row.links_json),
    bio: bio(row.extra_json),
    workCreditCount: row.work_credit_count,
    latestWorkCreditAt: row.latest_work_credit_at,
  };
}
function bio(value: string): string | null {
  const parsed = parseExtra(value).bio;
  return typeof parsed === "string" && parsed.trim() ? parsed.trim() : null;
}
function parseExtra(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    /* Malformed optional metadata is treated as empty. */
  }
  return {};
}
function clean(value: FormDataEntryValue | null): string | null {
  const result = String(value ?? "").trim();
  return result || null;
}
function limitValue(value: number, max: number): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(max, Math.floor(value)))
    : 1;
}

function lines(value: FormDataEntryValue | null): string[] {
  return String(value ?? "")
    .split(/\r?\n/u)
    .map(normalizeEntityName)
    .filter(Boolean);
}

function uniqueNames(values: string[]): string[] {
  const names = new Map<string, string>();
  for (const value of values) {
    const name = normalizeEntityName(value);
    const key = creatorNameKey(name);
    if (key && !names.has(key)) names.set(key, name);
  }
  return [...names.values()];
}

function isCreatorIdentityConstraintError(error: unknown): boolean {
  return /(?:unique|not null) constraint failed: (?:creators|creator_aliases)\.name_key/i.test(
    error instanceof Error ? error.message : String(error),
  );
}
