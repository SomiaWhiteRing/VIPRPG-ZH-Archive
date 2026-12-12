import { UiHttpError } from "@/lib/i18n/feedback";
import { getD1 } from "@/app/.server/db/d1";
import { readCharacterIndexStatic } from "./character-index-static";
import { auditedEntityBatch, classificationAuditSnapshot } from "@/app/.server/db/entity-audit";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { characterIndexPermission } from "@/lib/authz/character-permissions";
import { listPublicCharacterIndex } from "@/app/.server/db/taxonomy-library";
import { normalizeHttpUrl } from "@/app/.server/http/safe-url";
import { memoizeRequest, type AppRuntime } from "@/app/.server/runtime";
import type {
  CharacterCategory,
  CharacterIndexData,
  CharacterMembership,
} from "@/lib/character-index";
import {
  characterMembershipKey,
  characterNameOptions,
  characterNodeDescendants,
  sortCharacterNodes,
} from "@/lib/character-index";
import type { CharacterAliasSuggestion } from "@/lib/character-names";
import { HttpError } from "@/lib/http";

function structureStatements(database: D1Database) {
  return [
    database.prepare(
      "SELECT id,parent_id AS parentId,label,original_name AS originalName,source_url AS sourceUrl,sort_order AS sortOrder FROM character_categories ORDER BY sort_order,id",
    ),
    database.prepare(
      "SELECT category_id AS categoryId,character_id AS characterId,sort_order AS sortOrder,display_name AS displayName,original_name AS originalName FROM character_category_memberships ORDER BY sort_order,character_id",
    ),
  ];
}

const settledIndexes = new WeakMap<D1Database, { stamp: string; data: CharacterIndexData }>();

export function characterIndexStamp(runtime: AppRuntime) {
  return memoizeRequest(runtime, "character-index-stamp", () => runtime.db.withSession("first-primary")
    .prepare(`SELECT 'v1/' || d.shared_display_revision || '/' || t.revision || '/' || c.revision AS stamp
      FROM public_document_revision d,character_index_revision t,public_catalog_revision c
      WHERE d.id=1 AND t.id=1 AND c.id=1`).first<string>("stamp"));
}

export function readCharacterIndex(runtime: AppRuntime): Promise<CharacterIndexData> {
  return memoizeRequest(runtime, "character-index", async () => {
    const shared = runtime.env.PUBLIC_READ_MODELS;
    if (!shared) return loadCharacterIndex(runtime);
    const stamp = await characterIndexStamp(runtime);
    const cached = settledIndexes.get(runtime.db);
    if (stamp === null) return loadCharacterIndex(runtime);
    if (cached?.stamp === stamp) return cached.data;
    const data = await shared.getByName("character-index").characterIndex(stamp);
    settledIndexes.set(runtime.db, { stamp, data });
    return data;
  });
}

export function readCharacterIndexStructure(
  runtime: AppRuntime,
): Promise<Pick<CharacterIndexData, "categories" | "memberships">> {
  return memoizeRequest(runtime, "character-index-structure", async () => {
    const [categories, memberships] = await getD1(runtime).batch(
      structureStatements(getD1(runtime)),
    );
    return {
      categories: categories.results as CharacterCategory[],
      memberships: memberships.results as CharacterMembership[],
    };
  });
}

export async function loadCharacterIndex(
  runtime: AppRuntime,
): Promise<CharacterIndexData> {
  const [{ categories, memberships, sources }, { commentCounts, materialCounts }, characters] = await Promise.all([
    readCharacterIndexStatic(runtime),
    readCharacterCounts(runtime),
    listPublicCharacterIndex(runtime),
  ]);
  const urlsByCharacter = new Map<number, string[]>();
  for (const row of sources) {
    const urls = urlsByCharacter.get(row.characterId) ?? [];
    urls.push(row.url);
    urlsByCharacter.set(row.characterId, urls);
  }
  return {
    categories,
    memberships,
    characters: characters.map((character) => ({
      id: character.id,
      key: `character-${character.id}`,
      primaryName: character.primaryName,
      originalName: character.originalName,
      aliases: character.aliases,
      portrait: character.defaultPortrait,
      description: character.description,
      workCount: character.workCount,
      sourceUrls: urlsByCharacter.get(character.id) ?? [],
      commentCount: commentCounts.get(character.id) ?? 0,
      materialCount: materialCounts.get(character.id) ?? 0,
    })),
  };
}
export async function readCharacterCounts(
  runtime: AppRuntime,
  characterIds?: readonly number[],
) {
  if (characterIds?.length === 0)
    return {
      commentCounts: new Map<number, number>(),
      materialCounts: new Map<number, number>(),
    };
  const database = getD1(runtime);
  const selected =
    characterIds === undefined
      ? null
      : JSON.stringify([...new Set(characterIds)]);
  const commentFilter =
    selected === null
      ? ""
      : " AND c.character_id IN (SELECT value FROM json_each(?))";
  const materialFilter =
    selected === null
      ? ""
      : " WHERE character_id IN (SELECT value FROM json_each(?))";
  const [comments, materials] = await database.batch([
    database
      .prepare(
        `SELECT c.character_id AS characterId,COUNT(*) AS count FROM public_comments c
      WHERE c.character_id IS NOT NULL${commentFilter} GROUP BY c.character_id`,
      )
      .bind(...(selected === null ? [] : [selected])),
    database
      .prepare(
        `SELECT character_id AS characterId,material_count AS count
         FROM character_material_counts${materialFilter}`,
      )
      .bind(...(selected === null ? [] : [selected])),
  ]);
  const commentCounts = new Map(
    (comments.results as { characterId: number; count: number }[]).map(
      (row) => [row.characterId, row.count],
    ),
  );
  const materialCounts = new Map(
    (materials.results as { characterId: number; count: number }[]).map(
      (row) => [row.characterId, row.count],
    ),
  );
  return { commentCounts, materialCounts };
}
function text(
  value: unknown,
  field: string,
  required = false,
  max = 160,
): string | null {
  if (value !== null && value !== undefined && typeof value !== "string")
    throw new HttpError(400, `${field}格式不正确`);
  const result = String(value ?? "").trim();
  if ((required && !result) || result.length > max)
    throw new HttpError(
      400,
      `${field}${required ? "不能为空，且" : ""}不能超过 ${max} 个字符`,
    );
  return result || null;
}
export async function updateCharacterIndex(
  runtime: AppRuntime,
  body: Record<string, unknown>,
  actor: ArchiveUser,
): Promise<{ categoryId: string | null; characterId: number | null }> {
  const database = getD1(runtime);
  const permission = characterIndexPermission(body);
  if (!permission) throw new UiHttpError(400, "admin.characterIndex.error.unsupported");
  const save = (statements: D1PreparedStatement[], categoryIds: string[], characterIds: number[], siblingParent?: string | null) =>
    auditedEntityBatch(database, statements, {
      actor, eventType: "admin_character_classification_update", permission, source: "admin", operation: String(body.operation),
      targets: [...categoryIds.map((id) => ({ type: "category" as const, id })), ...characterIds.map((id) => ({ type: "character" as const, id }))],
      snapshot: classificationAuditSnapshot(categoryIds, characterIds, siblingParent),
    });
  const [categories, memberships, characters, aliases] = await database.batch([
    ...structureStatements(database),
    database.prepare(
      "SELECT id,primary_name AS primaryName,original_name AS originalName FROM characters",
    ),
    database.prepare(
      "SELECT character_id AS characterId,name,language FROM character_aliases",
    ),
  ]);
  const names = new Map<number, CharacterAliasSuggestion[]>();
  for (const row of aliases.results as (CharacterAliasSuggestion & {
    characterId: number;
  })[]) {
    const list = names.get(row.characterId) ?? [];
    list.push({ name: row.name, language: row.language });
    names.set(row.characterId, list);
  }
  const data = {
    categories: categories.results as CharacterCategory[],
    memberships: memberships.results as CharacterMembership[],
    characters: (
      characters.results as {
        id: number;
        primaryName: string;
        originalName: string;
      }[]
    ).map((character) => ({
      ...character,
      aliases: names.get(character.id) ?? [],
    })),
  };
  const categoryId = text(body.categoryId, "分类", false, 240);
  const category = data.categories.find((item) => item.id === categoryId);
  const requireCategory = (id: string | null) => {
    if (!id || !data.categories.some((item) => item.id === id))
      throw new UiHttpError(404, "admin.characterIndex.error.categoryMissing");
    return id;
  };
  const requireCharacter = (id: unknown) => {
    if (
      !Number.isSafeInteger(id) ||
      !data.characters.some((item) => item.id === id)
    )
      throw new UiHttpError(404, "admin.characterIndex.error.characterMissing");
    return id as number;
  };
  const selectedNames = (
    characterId: number,
    input: Record<string, unknown>,
    existing?: CharacterMembership,
  ) => {
    const character = data.characters.find((item) => item.id === characterId)!;
    const displayName = text(input.displayName, "中文显示名", true)!;
    const originalName = text(input.originalName, "日文显示名", true)!;
    if (
      (!characterNameOptions(character, "zh").includes(displayName) &&
        displayName !== existing?.displayName) ||
      (!characterNameOptions(character, "ja").includes(originalName) &&
        originalName !== existing?.originalName)
    )
      throw new UiHttpError(400, "admin.characterIndex.error.existingNames");
    return {
      displayName: displayName === character.primaryName ? null : displayName,
      originalName:
        originalName === character.originalName ? null : originalName,
    };
  };
  const children = (parentId: string | null) =>
    sortCharacterNodes([
      ...data.categories
        .filter((item) => item.parentId === parentId)
        .map((item) => ({
          id: item.id,
          categoryId: item.id,
          characterId: null as number | null,
          sortOrder: item.sortOrder,
        })),
      ...data.memberships
        .filter((item) => item.categoryId === parentId)
        .map((item) => ({
          id: characterMembershipKey(item.categoryId, item.characterId),
          categoryId: item.categoryId,
          characterId: item.characterId,
          sortOrder: item.sortOrder,
        })),
    ]);
  const nextOrder = (parentId: string | null) =>
    Math.max(-1, ...children(parentId).map((item) => item.sortOrder)) + 1;
  if (body.operation === "saveCategory") {
    if (body.categoryId != null && !category)
      throw new UiHttpError(404, "admin.characterIndex.error.categoryMissing");
    const parentId = text(body.parentId, "上级分类", false, 240);
    if (parentId) requireCategory(parentId);
    if (
      category &&
      parentId &&
      characterNodeDescendants(data.categories, category.id).has(parentId)
    )
      throw new UiHttpError(400, "admin.characterIndex.error.recursiveMove");
    const id = categoryId ?? crypto.randomUUID();
    const label = text(body.label, "分类名称", true);
    const original = text(body.originalName, "日文原名");
    const source = normalizeHttpUrl(
      text(body.sourceUrl, "来源链接", false, 2048),
      "来源链接",
    );
    const parentExpression = `CASE WHEN EXISTS(WITH RECURSIVE descendants(id) AS (SELECT ? UNION SELECT n.id FROM character_categories n JOIN descendants d ON n.parent_id=d.id) SELECT 1 FROM descendants WHERE id=?) THEN ? ELSE ? END`;
    const order =
      category?.parentId === parentId
        ? category.sortOrder
        : nextOrder(parentId);
    if (category) {
      const [result] = await save([database
        .prepare(
          `UPDATE character_categories SET parent_id=${parentExpression},label=?,original_name=?,source_url=?,sort_order=? WHERE id=?`,
        )
        .bind(id, parentId, id, parentId, label, original, source, order, id)], [id], []);
      if (!result.meta.changes)
        throw new UiHttpError(409, "admin.characterIndex.error.categoryMissing");
    } else {
      await save([database
        .prepare(
          `INSERT INTO character_categories(id,parent_id,label,original_name,source_url,sort_order) VALUES (?,?,?,?,?,?)`,
        )
        .bind(id, parentId, label, original, source, order)], [id], []);
    }
    return { categoryId: id, characterId: null };
  }
  if (body.operation === "deleteCategory") {
    requireCategory(categoryId);
    if (children(categoryId).length)
      throw new UiHttpError(409, "admin.characterIndex.error.notEmpty");
    await save([database
      .prepare("DELETE FROM character_categories WHERE id=?")
      .bind(categoryId)], [categoryId!], []);
    return { categoryId: category!.parentId, characterId: null };
  }
  if (body.operation === "addCharacters") {
    requireCategory(categoryId);
    if (
      !Array.isArray(body.characters) ||
      !body.characters.length ||
      body.characters.length > 100
    )
      throw new UiHttpError(400, "admin.characterIndex.error.memberLimit");
    const selected = body.characters.map((input: unknown) => {
      if (!input || typeof input !== "object" || Array.isArray(input))
        throw new UiHttpError(400, "admin.characterIndex.error.invalidSelection");
      const value = input as Record<string, unknown>;
      const characterId = requireCharacter(value.characterId);
      return { characterId, ...selectedNames(characterId, value) };
    });
    if (
      new Set(selected.map((item) => item.characterId)).size !== selected.length
    )
      throw new UiHttpError(400, "admin.characterIndex.error.duplicate");
    const order = nextOrder(categoryId);
    await save(
      selected.map((item, index) =>
        database
          .prepare(
            "INSERT INTO character_category_memberships(category_id,character_id,sort_order,display_name,original_name) VALUES (?,?,?,?,?) ON CONFLICT(category_id,character_id) DO NOTHING",
          )
          .bind(
            categoryId,
            item.characterId,
            order + index,
            item.displayName,
            item.originalName,
          ),
      ), [categoryId!], selected.map((item) => item.characterId),
    );
    return {
      categoryId,
      characterId: selected.length === 1 ? selected[0].characterId : null,
    };
  }
  if (body.operation === "saveMembership") {
    const characterId = requireCharacter(body.characterId);
    const target = requireCategory(
      text(body.targetCategoryId, "所属分类", true, 240),
    );
    const existing = data.memberships.find(
      (member) =>
        member.categoryId === categoryId && member.characterId === characterId,
    );
    if (!existing) throw new UiHttpError(409, "admin.characterIndex.error.membershipChanged");
    const names = selectedNames(characterId, body, existing);
    const statements: D1PreparedStatement[] = [];
    if (target !== categoryId) {
      if (
        categoryId &&
        data.memberships.some(
          (member) =>
            member.categoryId === target && member.characterId === characterId,
        )
      )
        throw new UiHttpError(409, "admin.characterIndex.error.alreadyMember");
      statements.push(
        database
          .prepare(
            "UPDATE character_category_memberships SET category_id=?,sort_order=?,display_name=?,original_name=? WHERE category_id=? AND character_id=?",
          )
          .bind(
            target,
            nextOrder(target),
            names.displayName,
            names.originalName,
            categoryId,
            characterId,
          ),
      );
    } else {
      statements.push(
        database
          .prepare(
            "UPDATE character_category_memberships SET display_name=?,original_name=? WHERE category_id=? AND character_id=?",
          )
          .bind(names.displayName, names.originalName, categoryId, characterId),
      );
    }
    await save(statements, [...new Set([categoryId!, target])], [characterId]);
    return { categoryId: target, characterId };
  }
  if (body.operation === "saveSources") {
    const characterId = requireCharacter(body.characterId);
    if (!Array.isArray(body.sourceUrls) || body.sourceUrls.length > 100)
      throw new UiHttpError(400, "admin.characterIndex.error.invalidSources");
    const urls = [
      ...new Set(
        body.sourceUrls.map(
          (url) =>
            normalizeHttpUrl(text(url, "来源链接", true, 2048), "来源链接")!,
        ),
      ),
    ];
    await save([
      database
        .prepare("DELETE FROM character_sources WHERE character_id=?")
        .bind(characterId),
      ...urls.map((url, order) =>
        database
          .prepare(
            "INSERT INTO character_sources(character_id,url,sort_order) VALUES (?,?,?)",
          )
          .bind(characterId, url, order),
      ),
    ], [], [characterId]);
    return {
      categoryId:
        data.memberships.find((member) => member.characterId === characterId)
          ?.categoryId ?? null,
      characterId,
    };
  }
  if (body.operation === "removeCharacter") {
    requireCategory(categoryId);
    const characterId = requireCharacter(body.characterId);
    await save([database
      .prepare(
        "DELETE FROM character_category_memberships WHERE category_id=? AND character_id=?",
      )
      .bind(categoryId, characterId)], [categoryId!], [characterId]);
    return { categoryId, characterId: null };
  }
  if (body.operation === "reorder") {
    requireCategory(categoryId);
    const characterId =
      body.characterId == null ? null : requireCharacter(body.characterId);
    const parentId = characterId === null ? category!.parentId : categoryId;
    const siblings = children(parentId);
    const index = siblings.findIndex(
      (item) =>
        item.categoryId === categoryId && item.characterId === characterId,
    );
    if (index < 0) throw new UiHttpError(409, "admin.characterIndex.error.parentChanged");
    if (body.direction !== "up" && body.direction !== "down")
      throw new UiHttpError(400, "admin.characterIndex.error.invalidDirection");
    const target = index + (body.direction === "up" ? -1 : 1);
    if (target < 0 || target >= siblings.length)
      return { categoryId, characterId };
    [siblings[index], siblings[target]] = [siblings[target], siblings[index]];
    await save(
      siblings.map((item, order) =>
        item.characterId === null
          ? database
              .prepare(
                "UPDATE character_categories SET sort_order=? WHERE id=? AND parent_id IS ?",
              )
              .bind(order, item.categoryId, parentId)
          : database
              .prepare(
                "UPDATE character_category_memberships SET sort_order=? WHERE category_id=? AND character_id=?",
              )
              .bind(order, item.categoryId, item.characterId),
      ), [...new Set(siblings.map((item) => item.categoryId).filter((id): id is string => id !== null))],
      siblings.flatMap((item) => item.characterId === null ? [] : [item.characterId]), parentId,
    );
    return { categoryId, characterId };
  }
  if (body.operation === "reorderTo") {
    requireCategory(categoryId);
    const characterId = requireCharacter(body.characterId);
    const targetCharacterId = requireCharacter(body.targetCharacterId);
    if (body.position !== "before" && body.position !== "after")
      throw new UiHttpError(400, "admin.characterIndex.error.invalidPosition");
    const parentId = categoryId;
    const siblings = children(parentId);
    const index = siblings.findIndex(
      (item) =>
        item.categoryId === categoryId && item.characterId === characterId,
    );
    const target = siblings.findIndex(
      (item) =>
        item.categoryId === categoryId &&
        item.characterId === targetCharacterId,
    );
    if (index < 0 || target < 0)
      throw new UiHttpError(409, "admin.characterIndex.error.membersChanged");
    if (index === target) return { categoryId, characterId: null };
    const [moved] = siblings.splice(index, 1);
    const insertAt =
      (target > index ? target - 1 : target) +
      (body.position === "after" ? 1 : 0);
    siblings.splice(insertAt, 0, moved);
    await save(
      siblings.map((item, order) =>
        item.characterId === null
          ? database
              .prepare(
                "UPDATE character_categories SET sort_order=? WHERE id=? AND parent_id IS ?",
              )
              .bind(order, item.categoryId, parentId)
          : database
              .prepare(
                "UPDATE character_category_memberships SET sort_order=? WHERE category_id=? AND character_id=?",
              )
              .bind(order, item.categoryId, item.characterId),
      ), [categoryId!], siblings.flatMap((item) => item.characterId === null ? [] : [item.characterId]), parentId,
    );
    return { categoryId, characterId: null };
  }
  throw new UiHttpError(400, "admin.characterIndex.error.unsupported");
}
