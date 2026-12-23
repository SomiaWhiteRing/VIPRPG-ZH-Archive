import type { CharacterPortraitRow } from "@/app/.server/db/character-portrait-library";
import {
  CHARACTER_PORTRAIT_COLUMNS,
  DEFAULT_CHARACTER_PORTRAIT_JOINS,
  PUBLIC_CHARACTER_PORTRAIT_CONDITION,
  mapCharacterPortrait,
} from "@/app/.server/db/character-portrait-library";
import { getD1 } from "@/app/.server/db/d1";
import { getCreditWorkFilters, type CreditCondition } from "@/app/.server/db/work-credit-filters";
import type { CreditFilters } from "@/lib/work-credit-filters";
import { workCreditOrder } from "@/app/.server/db/work-credit-order";
import type { WorkCreditSort } from "@/lib/params";
import type { AppRuntime } from "@/app/.server/runtime";
import type { CharacterCategory } from "@/lib/character-index";
import { characterNodePath } from "@/lib/character-index";
import type { CharacterMaterial } from "@/lib/character-materials";
import type { CharacterAliasSuggestion } from "@/lib/character-names";
import type {
  CharacterWork,
  CharacterWorkCredit,
} from "@/lib/dto/db/character-detail";

type DetailRow = CharacterPortraitRow & {
  id: number;
  primaryName: string;
  originalName: string;
  description: string | null;
  workCount: number;
};

export async function readPublicCharacter(
  runtime: AppRuntime,
  id: number,
) {
  const db = getD1(runtime);
  const row = await db
    .prepare(
      `SELECT ch.id,ch.primary_name AS primaryName,
    ch.original_name AS originalName,ch.description,${CHARACTER_PORTRAIT_COLUMNS},
    (SELECT COUNT(DISTINCT wc.work_id) FROM work_characters wc
      JOIN member_works visible ON visible.id=wc.work_id
      WHERE wc.character_id=ch.id) AS workCount
    FROM characters ch ${DEFAULT_CHARACTER_PORTRAIT_JOINS}
      AND ${PUBLIC_CHARACTER_PORTRAIT_CONDITION}
    WHERE ch.id=? LIMIT 1`,
    )
    .bind(id)
    .first<DetailRow>();
  if (!row) return null;
  runtime.memo.set(`public-target:character:${row.id}`, true);
  return {
    id: row.id,
    primaryName: row.primaryName,
    originalName: row.originalName,
    description: row.description,
    portrait: mapCharacterPortrait(row),
    workCount: Number(row.workCount),
  };
}

export async function getPublicCharacterDetail(
  runtime: AppRuntime,
  id: number,
) {
  const character = await readPublicCharacter(runtime, id);
  if (!character) return null;
  const db = getD1(runtime);

  const [aliases, sources, paths, faces, materials, works] =
    await db.batch([
      db
        .prepare(
          "SELECT name,language FROM character_aliases WHERE character_id=? ORDER BY language,name",
        )
        .bind(id),
      db
        .prepare(
          "SELECT url FROM character_sources WHERE character_id=? ORDER BY sort_order,url",
        )
        .bind(id),
      // Keep direct memberships separate from ancestors shared by several paths.
      db.prepare(`WITH RECURSIVE direct(id) AS (
          SELECT category_id FROM character_category_memberships WHERE character_id=?
        ), lineage(id) AS (
          SELECT id FROM direct
          UNION SELECT c.parent_id FROM lineage p JOIN character_categories c ON c.id=p.id
          WHERE c.parent_id IS NOT NULL
        )
        SELECT c.id,c.parent_id AS parentId,c.label,c.original_name AS originalName,
          c.id IN (SELECT id FROM direct) AS assigned
        FROM lineage p CROSS JOIN character_categories c ON c.id=p.id ORDER BY c.id`).bind(id),
      db
        .prepare(
          `SELECT 'faceset:' || fs.id AS id,'faceset' AS kind,fs.blob_sha256 AS blobSha256,fs.width_px AS width,fs.height_px AS height
      FROM character_face_sheet_bindings binding CROSS JOIN face_sheets fs ON fs.id=binding.face_sheet_id
      CROSS JOIN blobs b ON b.sha256=fs.blob_sha256
      WHERE binding.character_id=? AND fs.library_status='approved' AND b.status='active' AND b.content_type_hint LIKE 'image/%'
      ORDER BY binding.sort_order IS NULL,binding.sort_order,fs.source_order IS NULL,fs.source_order,fs.id`,
        )
        .bind(id),
      db
        .prepare(
          `SELECT 'material:' || m.id AS id,m.kind,m.blob_sha256 AS blobSha256,m.width_px AS width,m.height_px AS height
      FROM character_material_bindings binding JOIN character_materials m ON m.id=binding.material_id
      JOIN blobs b ON b.sha256=m.blob_sha256
      WHERE binding.character_id=? AND b.status='active' AND b.content_type_hint LIKE 'image/%'
      ORDER BY m.kind,binding.sort_order IS NULL,binding.sort_order,m.id`,
        )
        .bind(id),
      ...(character.workCount ? [characterWorksStatement(db, id, 5, 0)] : []),
    ]);
  const categories = paths.results as (Pick<CharacterCategory, "id" | "parentId" | "label" | "originalName"> & { assigned: number })[];
  return {
    ...character,
    aliases: aliases.results as CharacterAliasSuggestion[],
    sourceUrls: (sources.results as { url: string }[]).map(
      (source) => source.url,
    ),
    categories: categories.filter(category => category.assigned).map(category => ({
      id: category.id,
      path: characterNodePath(categories, category.id, runtime.uiLocale),
    })),
    works: groupCharacterWorks((works?.results ?? []) as CharacterWorkCredit[]),
    materials: [...faces.results, ...materials.results] as CharacterMaterial[],
  };
}

export async function browsePublicCharacterWorks(
  runtime: AppRuntime,
  id: number,
  input: { page: number; pageSize: number; sort: WorkCreditSort; filters: CreditFilters },
) {
  const character = await readPublicCharacter(runtime, id);
  if (!character) return null;
  const { condition, facets, total } = await getCreditWorkFilters(getD1(runtime), "character", id, input.filters, character.workCount);
  const pageSize = Number.isFinite(input.pageSize)
    ? Math.max(1, Math.min(50, Math.floor(input.pageSize)))
    : 1;
  const page = Number.isFinite(input.page)
    ? Math.max(1, Math.min(Math.max(1, Math.ceil(total / pageSize)), Math.floor(input.page)))
    : 1;
  if (!total) return { character, items: [], facets, total, page, pageSize };
  const credits = await characterWorksStatement(
    getD1(runtime), id, pageSize, (page - 1) * pageSize, input.sort, condition,
  ).all<CharacterWorkCredit>();
  return { character, items: groupCharacterWorks(credits.results), facets, total, page, pageSize };
}

function characterWorksStatement(
  db: D1Database,
  id: number,
  pageSize: number,
  offset: number,
  sort: WorkCreditSort = "upload",
  condition?: CreditCondition,
) {
  const order = workCreditOrder[sort];
  return db.prepare(
    `SELECT w.id,w.audience,wc.id AS creditId,COALESCE(w.chinese_title,w.original_title) AS title,w.original_title AS originalTitle,
      wc.display_name AS displayName,wc.role_key AS roleKey,wc.spoiler_level AS spoilerLevel,wc.notes,
      w.original_release_date AS releaseDate,w.engine_family AS engineFamily,w.language,
      COALESCE((SELECT group_concat(author_name,'、') FROM (
        SELECT trim(staff.display_name) AS author_name
        FROM work_staff staff JOIN creators author ON author.id=staff.creator_id
        WHERE staff.work_id=w.id AND staff.role_key='author' AND trim(staff.display_name)<>''
        ORDER BY staff.sort_order,author.name
      )),'') AS authorName,
      (SELECT ma.blob_sha256 FROM work_media_assets wma JOIN media_assets ma ON ma.id=wma.media_asset_id
       WHERE wma.work_id=w.id AND wma.role='cover' ORDER BY wma.sort_order LIMIT 1) AS coverBlobSha256
      FROM work_characters wc JOIN works w ON w.id=wc.work_id
      WHERE wc.character_id=? AND w.id IN (
        SELECT w.id FROM (SELECT DISTINCT work_id FROM work_characters WHERE character_id=?) credit
        CROSS JOIN member_works w ON w.id=credit.work_id
        WHERE 1=1${condition?.sql ?? ""}
        ORDER BY ${order}
        LIMIT ? OFFSET ?
      )
      ORDER BY ${order},wc.sort_order,wc.id`,
  ).bind(id, id, ...(condition?.binds ?? []), pageSize, offset);
}

function groupCharacterWorks(credits: CharacterWorkCredit[]): CharacterWork[] {
  const groupedWorks = new Map<number, CharacterWork>();
  for (const credit of credits) {
    const work = groupedWorks.get(credit.id);
    if (work) work.credits.push(credit);
    else groupedWorks.set(credit.id, { ...credit, credits: [credit] });
  }
  return [...groupedWorks.values()];
}
