import { getD1 } from "@/app/.server/db/d1";
import { auditedEntityBatch, relationAuditSnapshot } from "@/app/.server/db/entity-audit";
import type { AppRuntime } from "@/app/.server/runtime";
import {
  getRelationEditorCapabilities,
  hasPermission,
  type RelationEditorCapabilities,
} from "@/lib/authz/permissions";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { UiHttpError } from "@/lib/i18n/feedback";
import { isLanguageCode, relationInverse } from "@/lib/labels";

export type RelationType =
  | "adaptation"
  | "prequel"
  | "sequel"
  | "same_setting"
  | "alternative_setting"
  | "alternative_version"
  | "character"
  | "collaboration"
  | "version"
  | "main_version"
  | "collection"
  | "in_collection";

export type TranslationRole = "original" | "translation";

export type WorkRelationInput = {
  fromWorkId: number;
  toWorkId: number;
  relationType: RelationType;
};

export type WorkRelationUpdateInput = {
  relationType: RelationType;
};

export type TranslationRelationInput = {
  sourceWorkId: number;
  targetRole: TranslationRole;
  targetWorkId: number;
};

type RelationRow = {
  id: number;
  from_work_id: number;
  to_work_id: number;
  relation_type: RelationType;
  vice_versa: number;
  created_by_user_id: number | null;
};

type TranslationRoleRow = {
  source_work_id: number;
  target_work_id: number;
  target_role: TranslationRole;
};

export async function createWorkRelation(
  runtime: AppRuntime,
  input: WorkRelationInput,
  actor: ArchiveUser,
): Promise<{ id: number }> {
  assertPositiveIds(input.fromWorkId, input.toWorkId);
  assertRelationType(input.relationType);
  if (input.fromWorkId === input.toWorkId)
    throw new UiHttpError(400, "relation.error.self");
  await assertCanEditWorkRelations(
    runtime, input.fromWorkId, actor, "canCreateRelation",
  );
  await assertPublicRelationWorks(runtime, input.fromWorkId, input.toWorkId);
  const inverse = relationInverse(input.relationType);
  if (
    await hasLogicalRelation(
      runtime,
      input.fromWorkId,
      input.toWorkId,
      input.relationType,
      inverse as RelationType | null,
    )
  ) {
    throw new UiHttpError(409, "relation.error.duplicate");
  }
  const database = getD1(runtime);
  const statements = [
    database
      .prepare(
        `INSERT INTO work_relations (from_work_id,to_work_id,relation_type,vice_versa,created_by_user_id)
       VALUES (?, ?, ?, 0, ?)`,
      )
      .bind(input.fromWorkId, input.toWorkId, input.relationType, actor.id),
  ];
  if (inverse) {
    statements.push(
      database
        .prepare(
          `INSERT INTO work_relations (from_work_id,to_work_id,relation_type,vice_versa,created_by_user_id)
         VALUES (?, ?, ?, 1, ?)`,
        )
        .bind(
          input.toWorkId,
          input.fromWorkId,
          inverse as RelationType,
          actor.id,
        ),
    );
  }
  let result: Awaited<ReturnType<typeof database.batch>>;
  try {
    result = await auditedEntityBatch(database, statements, {
      actor, eventType: "work_relation_create", targets: [{ type: "work", id: input.fromWorkId }, { type: "work", id: input.toWorkId }],
      snapshot: relationAuditSnapshot(input.fromWorkId, input.toWorkId),
      permission: hasPermission(actor, "relation.create_any") ? "relation.create_any" : "relation.create", source: "public",
    });
  } catch (error) {
    if (isConstraintError(error)) throw new UiHttpError(409, "relation.error.duplicate");
    throw error;
  }
  const id = result[0]?.meta.last_row_id;
  if (!Number.isSafeInteger(id)) throw new Error("关联未创建");
  return { id };
}

export async function updateWorkRelation(
  runtime: AppRuntime,
  id: number,
  input: WorkRelationUpdateInput,
  actor: ArchiveUser,
): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new UiHttpError(400, "relation.error.invalidId");
  const row = await relationById(runtime, id);
  if (!row) throw new UiHttpError(404, "relation.error.missing");
  await assertCanEditWorkRelations(runtime, row.from_work_id, actor, "canUpdate");
  await assertPublicRelationWorks(runtime, row.from_work_id, row.to_work_id);
  assertRelationType(input.relationType);
  if (input.relationType === row.relation_type && row.vice_versa === 0) return;

  const database = getD1(runtime);
  const nextType = input.relationType;
  const inverse = relationInverse(nextType);
  const oldInverse = relationInverse(row.relation_type);
  const inverseRow = oldInverse
    ? await database
        .prepare(
          `SELECT id FROM work_relations
           WHERE from_work_id=? AND to_work_id=? AND relation_type=? AND vice_versa=?
           LIMIT 1`,
        )
        .bind(
          row.to_work_id,
          row.from_work_id,
          oldInverse,
          row.vice_versa === 0 ? 1 : 0,
        )
        .first<{ id: number }>()
    : null;
  const ignoredIds = [id, ...(inverseRow?.id ? [inverseRow.id] : [])];
  if (
    await hasLogicalRelation(
      runtime,
      row.from_work_id,
      row.to_work_id,
      nextType,
      inverse as RelationType | null,
      ignoredIds,
    )
  ) {
    throw new UiHttpError(409, "relation.error.duplicate");
  }
  const statements = [];
  if (inverseRow) {
    statements.push(
      database
        .prepare(`DELETE FROM work_relations WHERE id=?`)
        .bind(inverseRow.id),
    );
  }
  statements.push(
    database
      .prepare(
        `UPDATE work_relations SET relation_type=?,vice_versa=0 WHERE id=?`,
      )
      .bind(nextType, id),
  );
  if (inverse) {
    statements.push(
      database
        .prepare(
          `INSERT INTO work_relations(from_work_id,to_work_id,relation_type,vice_versa,created_by_user_id)
           VALUES(?,?,?,1,?)`,
        )
        .bind(
          row.to_work_id,
          row.from_work_id,
          inverse,
          row.created_by_user_id,
        ),
    );
  }
  try {
    await auditedEntityBatch(database, statements, {
      actor, eventType: "work_relation_update", targets: [{ type: "work", id: row.from_work_id }, { type: "work", id: row.to_work_id }],
      snapshot: relationAuditSnapshot(row.from_work_id, row.to_work_id),
      permission: hasPermission(actor, "relation.update_any") ? "relation.update_any" : null, source: "public",
    });
  } catch (error) {
    if (isConstraintError(error)) throw new UiHttpError(409, "relation.error.duplicate");
    throw error;
  }
}

export async function deleteWorkRelation(
  runtime: AppRuntime,
  id: number,
  actor: ArchiveUser,
): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new UiHttpError(400, "relation.error.invalidId");
  const row = await relationById(runtime, id);
  if (!row) throw new UiHttpError(404, "relation.error.missing");
  await assertCanEditWorkRelations(runtime, row.from_work_id, actor, "canDeleteRelation");
  const database = getD1(runtime);
  const statements = [
    database.prepare(`DELETE FROM work_relations WHERE id=?`).bind(id),
  ];
  if (row.vice_versa === 0) {
    const inverse = relationInverse(row.relation_type);
    if (inverse) {
      statements.push(
        database
          .prepare(
            `DELETE FROM work_relations WHERE from_work_id=? AND to_work_id=? AND relation_type=? AND vice_versa=1`,
          )
          .bind(row.to_work_id, row.from_work_id, inverse),
      );
    }
  } else {
    const inverse = relationInverse(row.relation_type);
    if (inverse) {
      statements.push(
        database
          .prepare(
            `DELETE FROM work_relations WHERE from_work_id=? AND to_work_id=? AND relation_type=? AND vice_versa=0`,
          )
          .bind(row.to_work_id, row.from_work_id, inverse),
      );
    }
  }
  await auditedEntityBatch(database, statements, {
    actor, eventType: "work_relation_delete", targets: [{ type: "work", id: row.from_work_id }, { type: "work", id: row.to_work_id }],
    snapshot: relationAuditSnapshot(row.from_work_id, row.to_work_id),
    permission: hasPermission(actor, "relation.delete_any") ? "relation.delete_any" : null, source: "public",
  });
}

export async function createTranslationRelation(
  runtime: AppRuntime,
  input: TranslationRelationInput,
  actor: ArchiveUser,
): Promise<{ id: number }> {
  assertPositiveIds(input.sourceWorkId, input.targetWorkId);
  if (input.sourceWorkId === input.targetWorkId)
    throw new UiHttpError(400, "relation.error.self");
  if (input.targetRole !== "original" && input.targetRole !== "translation")
    throw new UiHttpError(400, "relation.error.translationRole");
  await assertCanEditWorkRelations(
    runtime, input.sourceWorkId, actor, "canCreateTranslation",
  );
  const database = getD1(runtime);
  const originalSourceId =
    input.targetRole === "original" ? input.sourceWorkId : input.targetWorkId;
  const validation = await database.batch([
    database
      .prepare(
        `SELECT w.id,w.language
         FROM public_works w
         WHERE w.id IN (?,?)`,
      )
      .bind(input.sourceWorkId, input.targetWorkId),
    database
      .prepare(
        `SELECT source_work_id,target_work_id,target_role
         FROM translation_relations
         WHERE source_work_id IN (?,?) OR target_work_id IN (?,?)`,
      )
      .bind(
        input.sourceWorkId,
        input.targetWorkId,
        input.sourceWorkId,
        input.targetWorkId,
      ),
    database
      .prepare(
        `SELECT 1 AS present FROM translation_relations
         WHERE source_work_id=? AND target_role='original' LIMIT 1`,
      )
      .bind(originalSourceId),
    database
      .prepare(
        `SELECT 1 AS present FROM translation_relations
         WHERE (source_work_id=? AND target_work_id=?)
            OR (source_work_id=? AND target_work_id=?)
         LIMIT 1`,
      )
      .bind(
        input.sourceWorkId,
        input.targetWorkId,
        input.targetWorkId,
        input.sourceWorkId,
      ),
  ]);
  const works = (validation[0].results ?? []) as Array<{
    id: number;
    language: string;
  }>;
  const source = works.find((work) => work.id === input.sourceWorkId);
  const target = works.find((work) => work.id === input.targetWorkId);
  if (!source || !target) throw new UiHttpError(404, "relation.error.publicWorkRequired");
  if (
    !isLanguageCode(source.language) ||
    !isLanguageCode(target.language) ||
    source.language === target.language
  )
    throw new UiHttpError(400, "relation.error.sameLanguage");

  const sourceGameRole: TranslationRole =
    input.targetRole === "original" ? "translation" : "original";
  const targetGameRole: TranslationRole =
    sourceGameRole === "original" ? "translation" : "original";
  const relationRows = (validation[1].results ?? []) as TranslationRoleRow[];
  const currentRole = translationRoleFromRows(input.sourceWorkId, relationRows);
  if (currentRole && currentRole !== sourceGameRole)
    throw new UiHttpError(400, "relation.error.conflictingRoles");
  const targetExistingRole = translationRoleFromRows(
    input.targetWorkId,
    relationRows,
  );
  if (targetExistingRole && targetExistingRole !== targetGameRole)
    throw new UiHttpError(400, "relation.error.conflictingRoles");
  const targetRole =
    input.targetRole === "original" ? "translation" : "original";
  if (validation[2].results?.length)
    throw new UiHttpError(409, "relation.error.oneOriginal");
  if (validation[3].results?.length)
    throw new UiHttpError(409, "relation.error.translationDuplicate");

  let result: Awaited<ReturnType<typeof database.batch>>;
  try {
    result = await auditedEntityBatch(database, [
      database
        .prepare(
          `INSERT INTO translation_relations (source_work_id,target_role,target_work_id,vice_versa,created_by_user_id)
           VALUES (?, ?, ?, 0, ?)`,
        )
        .bind(
          input.sourceWorkId,
          input.targetRole,
          input.targetWorkId,
          actor.id,
        ),
      database
        .prepare(
          `INSERT INTO translation_relations (source_work_id,target_role,target_work_id,vice_versa,created_by_user_id)
           VALUES (?, ?, ?, 1, ?)`,
        )
        .bind(input.targetWorkId, targetRole, input.sourceWorkId, actor.id),
    ], {
      actor, eventType: "translation_relation_create", targets: [{ type: "work", id: input.sourceWorkId }, { type: "work", id: input.targetWorkId }],
      snapshot: relationAuditSnapshot(input.sourceWorkId, input.targetWorkId, true),
      permission: hasPermission(actor, "translation_relation.create_any") ? "translation_relation.create_any" : "translation_relation.create", source: "public",
    });
  } catch (error) {
    if (isConstraintError(error))
      throw new UiHttpError(409, "relation.error.translationConflict");
    throw error;
  }
  const id = result[0]?.meta.last_row_id;
  if (!Number.isSafeInteger(id)) throw new Error("翻译关联未创建");
  return { id };
}

export async function deleteTranslationRelation(
  runtime: AppRuntime,
  id: number,
  actor: ArchiveUser,
): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new UiHttpError(400, "relation.error.invalidId");
  const row = await getD1(runtime)
    .prepare(
      `SELECT id,source_work_id,target_role,target_work_id,vice_versa,created_by_user_id FROM translation_relations WHERE id=?`,
    )
    .bind(id)
    .first<{
      id: number;
      source_work_id: number;
      target_role: TranslationRole;
      target_work_id: number;
      vice_versa: number;
      created_by_user_id: number | null;
    }>();
  if (!row) throw new UiHttpError(404, "relation.error.translationMissing");
  await assertCanEditWorkRelations(
    runtime, row.source_work_id, actor, "canDeleteTranslation",
  );
  await auditedEntityBatch(getD1(runtime), [
    getD1(runtime)
      .prepare(`DELETE FROM translation_relations WHERE id=?`)
      .bind(id),
    getD1(runtime)
      .prepare(
        `DELETE FROM translation_relations WHERE source_work_id=? AND target_work_id=? AND vice_versa=?`,
      )
      .bind(
        row.target_work_id,
        row.source_work_id,
        row.vice_versa === 0 ? 1 : 0,
      ),
  ], {
    actor, eventType: "translation_relation_delete", targets: [{ type: "work", id: row.source_work_id }, { type: "work", id: row.target_work_id }],
    snapshot: relationAuditSnapshot(row.source_work_id, row.target_work_id, true),
    permission: hasPermission(actor, "translation_relation.delete_any") ? "translation_relation.delete_any" : null, source: "public",
  });
}

async function relationById(
  runtime: AppRuntime,
  id: number,
): Promise<RelationRow | null> {
  return getD1(runtime)
    .prepare(
      `SELECT id,from_work_id,to_work_id,relation_type,vice_versa,created_by_user_id
       FROM work_relations WHERE id=?`,
    )
    .bind(id)
    .first<RelationRow>();
}

function translationRoleFromRows(
  workId: number,
  rows: TranslationRoleRow[],
): TranslationRole | null {
  for (const row of rows) {
    if (row.source_work_id !== workId && row.target_work_id !== workId)
      continue;
    return row.source_work_id === workId
      ? row.target_role === "original"
        ? "translation"
        : "original"
      : row.target_role === "original"
        ? "original"
        : "translation";
  }
  return null;
}

export async function assertTranslationLanguageChangeAllowed(
  runtime: AppRuntime,
  workId: number,
  language: string,
): Promise<void> {
  const rows = await getD1(runtime)
    .prepare(
      `SELECT w.language
     FROM translation_relations tr
     JOIN works w ON w.id = CASE WHEN tr.source_work_id = ? THEN tr.target_work_id ELSE tr.source_work_id END
     WHERE tr.source_work_id = ? OR tr.target_work_id = ?`,
    )
    .bind(workId, workId, workId)
    .all<{ language: string }>();
  if ((rows.results ?? []).some((row) => row.language === language)) {
    throw new UiHttpError(400, "relation.error.languageChange");
  }
}

async function hasLogicalRelation(
  runtime: AppRuntime,
  fromWorkId: number,
  toWorkId: number,
  type: RelationType,
  inverse: RelationType | null,
  ignoreIds: number[] = [],
): Promise<boolean> {
  const clauses = [`(from_work_id=? AND to_work_id=? AND relation_type=?)`];
  const binds: Array<string | number> = [fromWorkId, toWorkId, type];
  if (inverse) {
    clauses.push(`(from_work_id=? AND to_work_id=? AND relation_type=?)`);
    binds.push(toWorkId, fromWorkId, inverse);
  }
  const ignored = ignoreIds.length
    ? ` AND id NOT IN (${ignoreIds.map(() => "?").join(",")})`
    : "";
  binds.push(...ignoreIds);
  return Boolean(
    await getD1(runtime)
      .prepare(
        `SELECT 1 FROM work_relations WHERE (${clauses.join(" OR ")})${ignored} LIMIT 1`,
      )
      .bind(...binds)
      .first(),
  );
}

async function assertPublicRelationWorks(
  runtime: AppRuntime,
  ...ids: number[]
): Promise<void> {
  const placeholders = ids.map(() => "?").join(",");
  const rows = await getD1(runtime)
    .prepare(`SELECT id FROM public_works WHERE id IN (${placeholders})`)
    .bind(...ids)
    .all<{ id: number }>();
  if (rows.results.length !== ids.length)
    throw new UiHttpError(404, "relation.error.publicWorkRequired");
}
export async function getWorkRelationEditorCapabilities(
  runtime: AppRuntime,
  workId: number,
  actor: ArchiveUser | null,
): Promise<RelationEditorCapabilities> {
  const work = actor?.status === "active"
    ? await getD1(runtime)
        .prepare(`SELECT
          EXISTS(SELECT 1 FROM work_uploaders WHERE work_id=w.id AND user_id=?) AS is_uploader,
          (w.status='published' AND w.audience='public') AS is_public
          FROM works w WHERE w.id=?`)
        .bind(actor.id, workId)
        .first<{ is_uploader: number; is_public: number }>()
    : null;
  return workRelationCapabilities(actor, work?.is_uploader === 1, work?.is_public === 1);
}

export function workRelationCapabilities(actor: ArchiveUser | null, isUploader: boolean, isPublic: boolean): RelationEditorCapabilities {
  const capabilities = getRelationEditorCapabilities(actor, isUploader);
  return {
    ...capabilities,
    canCreateRelation: capabilities.canCreateRelation && isPublic,
    canCreateTranslation: capabilities.canCreateTranslation && isPublic,
    canUpdate: capabilities.canUpdate && isPublic,
  };
}

async function assertCanEditWorkRelations(
  runtime: AppRuntime,
  workId: number,
  actor: ArchiveUser,
  capability: keyof RelationEditorCapabilities,
): Promise<void> {
  // Only the operated side requires ownership; its inverse is maintained atomically.
  const capabilities = await getWorkRelationEditorCapabilities(
    runtime, workId, actor,
  );
  if (!capabilities[capability])
    throw new UiHttpError(403, "relation.error.forbidden");
}
function assertRelationType(value: string): asserts value is RelationType {
  if (
    ![
      "adaptation",
      "prequel",
      "sequel",
      "same_setting",
      "alternative_setting",
      "alternative_version",
      "character",
      "collaboration",
      "version",
      "main_version",
      "collection",
      "in_collection",
    ].includes(value)
  )
    throw new UiHttpError(400, "relation.error.invalidType");
}
function assertPositiveIds(...values: number[]): void {
  if (values.some((value) => !Number.isSafeInteger(value) || value <= 0))
    throw new UiHttpError(400, "relation.error.invalidWork");
}
function isConstraintError(error: unknown): boolean {
  return /constraint|unique|already exists/i.test(
    error instanceof Error ? error.message : String(error),
  );
}
