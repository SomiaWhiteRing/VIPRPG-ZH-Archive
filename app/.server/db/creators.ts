import { d1List, getD1 } from "@/app/.server/db/d1";
import type { AppRuntime } from "@/app/.server/runtime";
import type {
  ConfirmedCreatorSelection,
  CreatorSelection,
} from "@/lib/creator-names";
import { creatorNameKey, creatorSelectionKey } from "@/lib/creator-names";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { normalizeEntityName } from "@/lib/entity-name";
import { HttpError } from "@/lib/http";
import { isExtraStaffRole } from "@/lib/staff-credits";

export async function getWorkTranslators(
  runtime: AppRuntime,
  workId: number,
): Promise<ConfirmedCreatorSelection[]> {
  const rows = await getD1(runtime)
    .prepare(
      `SELECT c.id,c.name,ws.display_name FROM work_staff ws
    JOIN creators c ON c.id=ws.creator_id WHERE ws.work_id=? AND ws.role_key='translator' ORDER BY ws.sort_order,c.id`,
    )
    .bind(workId)
    .all<{ id: number; name: string; display_name: string }>();
  return (rows.results ?? []).map((row) => ({
    kind: "existing",
    creatorId: row.id,
    name: row.name,
    displayName: row.display_name,
  }));
}

export type WorkStaffCreditInput = {
  selection: CreatorSelection;
  roleKey:
    | "author"
    | "scenario"
    | "graphics"
    | "music"
    | "planning"
    | "programming"
    | "translator"
    | "other";
  roleLabel: string | null;
  notes: string | null;
};

export function parseCreatorSelection(value: unknown): CreatorSelection {
  if (!isRecord(value)) {
    throw new HttpError(400, "制作人员选择格式不合法，请重新选择后再提交。", undefined, "upload.staff.error.selectionFormat");
  }
  const name = normalizeEntityName(stringValue(value.name));
  const displayName = normalizeEntityName(stringValue(value.displayName));
  if (!name || !displayName) {
    throw new HttpError(400, "制作人员名称和本作署名不能为空。", undefined, "upload.staff.error.nameRequired");
  }
  if (value.kind === "existing") {
    const creatorId = Number(value.creatorId);
    if (!Number.isSafeInteger(creatorId) || creatorId <= 0) {
      throw new HttpError(400, "制作人员身份不合法，请重新选择后再提交。", undefined, "upload.staff.error.identity");
    }
    return { kind: "existing", creatorId, name, displayName };
  }
  if (value.kind === "new") {
    if (
      value.sourceUserId !== undefined &&
      (!Number.isSafeInteger(value.sourceUserId) ||
        Number(value.sourceUserId) <= 0)
    ) {
      throw new HttpError(400, "制作人员预填来源不合法。", undefined, "upload.staff.error.prefillSource");
    }
    return {
      kind: "new",
      name,
      displayName,
      ...(value.sourceUserId !== undefined
        ? { sourceUserId: Number(value.sourceUserId) }
        : {}),
    };
  }
  throw new HttpError(400, "制作人员选择类型不合法，请重新选择后再提交。", undefined, "upload.staff.error.selectionType");
}

export function parseCreatorSelectionJson(
  value: FormDataEntryValue | null,
): CreatorSelection | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return parseCreatorSelection(JSON.parse(value));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "制作人员选择无法读取，请重新选择后再提交。", undefined, "upload.staff.error.selectionUnreadable");
  }
}

export function parseTranslatorSelectionsJson(
  value: FormDataEntryValue | null,
): CreatorSelection[] {
  if (typeof value !== "string") throw new HttpError(400, "缺少译者资料。", undefined, "upload.staff.error.translatorsRequired");
  let items: unknown;
  try {
    items = JSON.parse(value);
  } catch {
    throw new HttpError(400, "译者资料无法读取。", undefined, "upload.staff.error.translatorsUnreadable");
  }
  if (!Array.isArray(items)) throw new HttpError(400, "译者资料必须为列表。", undefined, "upload.staff.error.translatorsList");
  return items.map(parseCreatorSelection);
}

export function parseExtraStaffJson(
  value: FormDataEntryValue | null,
): WorkStaffCreditInput[] {
  const credits = parseWorkStaffJson(value);
  if (credits.some((credit) => !isExtraStaffRole(credit.roleKey)))
    throw new HttpError(400, "其他制作人员职务不合法。", undefined, "upload.staff.error.extraRole");
  return credits;
}

export function parseWorkStaffJson(
  value: FormDataEntryValue | null,
): WorkStaffCreditInput[] {
  if (typeof value !== "string") throw new HttpError(400, "缺少制作人员资料。", undefined, "upload.staff.error.staffRequired");
  let items: unknown;
  try {
    items = JSON.parse(value);
  } catch {
    throw new HttpError(400, "制作人员资料无法读取。", undefined, "upload.staff.error.staffUnreadable");
  }
  if (!Array.isArray(items))
    throw new HttpError(400, "制作人员资料必须为列表。", undefined, "upload.staff.error.staffList");
  return items.map((item: unknown) => {
    if (
      !isRecord(item) ||
      !(
        item.roleKey === "author" ||
        item.roleKey === "translator" ||
        isExtraStaffRole(item.roleKey)
      ) ||
      (item.roleLabel !== null && typeof item.roleLabel !== "string") ||
      (item.notes !== null && typeof item.notes !== "string")
    ) {
      throw new HttpError(400, "制作人员职务格式不合法。", undefined, "upload.staff.error.roleFormat");
    }
    const roleLabel =
      typeof item.roleLabel === "string" ? item.roleLabel.trim() || null : null;
    if (item.roleKey === "other" && !roleLabel)
      throw new HttpError(400, "请填写其他职务的名称。", undefined, "upload.staff.error.customRoleRequired");
    return {
      selection: parseCreatorSelection(item.selection),
      roleKey: item.roleKey,
      roleLabel,
      notes: typeof item.notes === "string" ? item.notes.trim() || null : null,
    };
  });
}

export async function prepareWorkStaffStatements(input: {
  database: D1Database;
  workId: number;
  credits: WorkStaffCreditInput[];
  submitter?: {
    user: Pick<ArchiveUser, "id" | "avatarBlobSha256">;
    origin: string;
  };
}): Promise<D1PreparedStatement[]> {
  const credits = input.credits.map((credit) => ({
    ...credit,
    selection: parseCreatorSelection(credit.selection),
    roleLabel: credit.roleLabel?.trim() || null,
    notes: credit.notes?.trim() || null,
  }));
  const names = new Set<string>();
  const ids = new Set<number>();
  for (const { selection } of credits) {
    if (selection.kind === "new") names.add(creatorNameKey(selection.name));
    else ids.add(selection.creatorId);
  }
  if (names.size) {
    // Preserve the first matching creator for each normalized name or alias.
    // Both arms bind this list within the same 100-parameter statement.
    const keys = d1List([...names], 50);
    const rows = await input.database.prepare(`SELECT name_key AS key,id,name FROM creators WHERE name_key IN (${keys.sql})
      UNION SELECT a.name_key,c.id,c.name FROM creator_aliases a JOIN creators c ON c.id=a.creator_id
        WHERE a.name_key IN (${keys.sql})
      ORDER BY 1,2`).bind(...keys.binds, ...keys.binds).all<{ key: string; id: number; name: string }>();
    const resolvedNames = new Map<string, { id: number; name: string }>();
    for (const row of rows.results) {
      if (!resolvedNames.has(row.key)) resolvedNames.set(row.key, row);
      ids.delete(row.id);
    }
    for (const credit of credits) {
      const selection = credit.selection;
      if (selection.kind !== "new") continue;
      const existing = resolvedNames.get(creatorNameKey(selection.name));
      if (existing) {
        credit.selection = {
          kind: "existing",
          creatorId: existing.id,
          name: existing.name,
          displayName: selection.displayName,
        };
      }
    }
  }
  if (ids.size) {
    const selected = d1List([...ids]);
    const rows = await input.database.prepare(`SELECT id FROM creators WHERE id IN (${selected.sql})`)
      .bind(...selected.binds).all<{ id: number }>();
    for (const row of rows.results) ids.delete(row.id);
  }
  const missingId = ids.values().next().value;
  if (missingId !== undefined) {
    throw new HttpError(
      409,
      `制作人员 #${missingId} 已不存在，请刷新页面并重新选择。`,
      "creator_selection_stale",
      "upload.staff.error.staleSelection",
      { id: missingId },
    );
  }

  // A self translator may also appear earlier in the list as an author.
  const selfTranslatorNames = new Set(
    credits.flatMap(({ selection, roleKey }) =>
      input.submitter &&
      roleKey === "translator" &&
      selection.kind === "new" &&
      selection.sourceUserId === input.submitter.user.id
        ? [creatorNameKey(selection.name)]
        : [],
    ),
  );
  const statements: D1PreparedStatement[] = [];
  const seen = new Set<string>();
  for (const [sortOrder, credit] of credits.entries()) {
    const identity = creatorSelectionKey(credit.selection);
    const key = `${identity}:${credit.roleKey}`;
    if (seen.has(key))
      throw new HttpError(400, "已有这条署名，请移除重复的制作人员职务。", undefined, "upload.staff.error.duplicateRole");
    seen.add(key);
    const { selection } = credit;
    if (selection.kind === "existing") {
      statements.push(
        input.database
          .prepare(
            `INSERT INTO work_staff(
               work_id,creator_id,display_name,role_key,role_label,notes,sort_order
             ) VALUES(?,?,?,?,?,?,?)`,
          )
          .bind(
            input.workId,
            selection.creatorId,
            selection.displayName,
            credit.roleKey,
            credit.roleLabel,
            credit.notes,
            sortOrder,
          ),
      );
      continue;
    }

    const nameKey = creatorNameKey(selection.name);
    const submitter = selfTranslatorNames.has(nameKey) ? input.submitter : null;

    statements.push(
      input.database
        .prepare(
          `INSERT INTO creators(name,name_key,avatar_blob_sha256,links_json)
           SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM creator_aliases WHERE name_key=?)
           ON CONFLICT(name_key) DO NOTHING`,
        )
        .bind(
          selection.name,
          nameKey,
          submitter?.user.avatarBlobSha256 ?? null,
          JSON.stringify(
            submitter
              ? [{ label: "主页", url: `${submitter.origin}/users/${submitter.user.id}` }]
              : [],
          ),
          nameKey,
        ),
      input.database
        .prepare(
          `INSERT INTO work_staff(
             work_id,creator_id,display_name,role_key,role_label,notes,sort_order
           ) SELECT ?,id,?,?,?,?,? FROM (
             SELECT id FROM creators WHERE name_key=?
             UNION SELECT creator_id AS id FROM creator_aliases WHERE name_key=?
           )`,
        )
        .bind(
          input.workId,
          selection.displayName,
          credit.roleKey,
          credit.roleLabel,
          credit.notes,
          sortOrder,
          nameKey,
          nameKey,
        ),
    );
  }
  return statements;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
