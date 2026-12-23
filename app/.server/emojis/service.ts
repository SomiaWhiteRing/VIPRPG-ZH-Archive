import {
  FACE_EMOJI_PATTERN,
  emojiIds,
  emojiCellKey,
  type FaceEmoji,
  type FaceEmojiCell,
  type EmojiSheet,
  type EmojiGroup,
  type EmojiLibraryData,
} from "@/lib/face-emojis";
import { UiHttpError } from "@/lib/i18n/feedback";
import {
  readCharacterPickerCategories,
  readCharacterPickerPage,
} from "@/app/.server/db/character-picker";

const columns = `e.id,e.blob_sha256 AS blobSha256,e.cell_row AS row,e.cell_column AS column,e.flipped,
 e.width_px AS width,e.height_px AS height,EXISTS(SELECT 1 FROM available_face_emojis a WHERE a.id=e.id) AS available`;
type Row = Omit<FaceEmoji, "available" | "sources" | "flipped"> & { flipped: number; available: number };
export async function readEmojis(
  db: D1Database,
  ids: number[],
): Promise<FaceEmoji[]> {
  if (!ids.length) return [];
  const [rows, sources] = await db.batch([
    db
      .prepare(
        `SELECT ${columns} FROM face_emoji_refs e WHERE e.id IN(SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(ids)),
    db
      .prepare(
        `SELECT DISTINCT e.id AS emojiId,ch.id,ch.primary_name AS name,ch.original_name AS originalName FROM face_emoji_refs e
      JOIN face_sheets fs ON fs.blob_sha256=e.blob_sha256
      JOIN character_face_sheet_bindings binding ON binding.face_sheet_id=fs.id
      JOIN characters ch ON ch.id=binding.character_id
      WHERE e.id IN(SELECT value FROM json_each(?)) ORDER BY ch.primary_name,ch.id`,
      )
      .bind(JSON.stringify(ids)),
  ]);
  const sourceMap = new Map<number, FaceEmoji["sources"]>();
  for (const row of sources.results as {
    emojiId: number;
    id: number;
    name: string;
    originalName: string;
  }[]) {
    const list = sourceMap.get(row.emojiId) ?? [];
    list.push({ id: row.id, name: row.name, originalName: row.originalName });
    sourceMap.set(row.emojiId, list);
  }
  const map = new Map(
    (rows.results as Row[]).map((row) => [
      row.id,
      {
        ...row,
        available: !!row.available,
        flipped: !!row.flipped,
        sources: sourceMap.get(row.id) ?? [],
      },
    ]),
  );
  return ids.flatMap((id) => (map.has(id) ? [map.get(id)!] : []));
}
export async function bodyEmojis(db: D1Database, bodies: (string | null)[]) {
  return readEmojis(db, [
    ...new Set(bodies.flatMap((body) => emojiIds(body ?? ""))),
  ]);
}
export async function validateBodyEmojis(
  db: D1Database,
  body: string,
  previous = "",
) {
  if (
    [...body.matchAll(FACE_EMOJI_PATTERN)].some(
      (match) => !Number.isSafeInteger(Number(match[1])),
    )
  )
    throw new UiHttpError(400, "emoji.error.reference");
  const old = new Set(emojiIds(previous));
  const ids = emojiIds(body).filter((id) => !old.has(id));
  if (!ids.length) return;
  const row = await db.prepare("SELECT COUNT(*) AS count FROM available_face_emojis WHERE id IN(SELECT value FROM json_each(?))")
    .bind(JSON.stringify(ids)).first<{ count: number }>();
  if (row?.count !== ids.length)
    throw new UiHttpError(400, "emoji.error.body");
}
export async function defaults(db: D1Database) {
  const rows = await db
    .prepare("SELECT emoji_id AS id FROM default_face_emojis ORDER BY position")
    .all<{ id: number }>();
  return readEmojis(
    db,
    rows.results.map((r) => r.id),
  );
}
export async function libraryData(db: D1Database, userId: number): Promise<EmojiLibraryData> {
  const [favorites, groups, assignments] = await db.batch([
    db.prepare("SELECT emoji_id AS id FROM user_face_emojis WHERE user_id=? ORDER BY touched_at DESC,position,emoji_id").bind(userId),
    db.prepare("SELECT id,name FROM user_emoji_groups WHERE user_id=? ORDER BY position,id").bind(userId),
    db.prepare(`SELECT i.emoji_id AS emojiId,i.group_id AS groupId FROM user_emoji_group_items i
      JOIN user_emoji_groups g ON g.user_id=i.user_id AND g.id=i.group_id
      WHERE i.user_id=? ORDER BY g.position,g.id,i.emoji_id`).bind(userId),
  ]);
  const rows = favorites.results as { id: number }[];
  const emojis = await readEmojis(db, rows.map((row) => row.id));
  const memberships = new Map<number, number[]>();
  for (const row of assignments.results as { emojiId: number; groupId: number }[]) {
    const list = memberships.get(row.emojiId) ?? [];
    list.push(row.groupId);
    memberships.set(row.emojiId, list);
  }
  return { userId, groups: groups.results as EmojiGroup[], emojis: emojis.map((emoji) => ({ ...emoji, groupIds: memberships.get(emoji.id) ?? [] })) };
}
export async function initializeLibrary(
  db: D1Database,
  userId: number,
) {
  await db.batch([
    db
      .prepare(
        `INSERT INTO user_face_emojis(user_id,emoji_id,touched_at,position)
      SELECT ?,d.emoji_id,1,d.position FROM default_face_emojis d
      WHERE NOT EXISTS(SELECT 1 FROM user_emoji_library_state WHERE user_id=?)
      AND EXISTS(SELECT 1 FROM available_face_emojis a WHERE a.id=d.emoji_id)
      AND NOT EXISTS(SELECT 1 FROM user_face_emojis mine WHERE mine.user_id=? AND mine.emoji_id=d.emoji_id)`,
      )
      .bind(userId, userId, userId),
    // Older deployments still require this column during the upgrade.
    db
      .prepare("INSERT INTO user_emoji_library_state(user_id,initialization_token,activity) VALUES(?,'',1) ON CONFLICT(user_id) DO NOTHING")
      .bind(userId),
  ]);
}
export function parseCells(value: unknown): FaceEmojiCell[] {
  if (!Array.isArray(value) || value.length > 256)
    throw new UiHttpError(400, "emoji.library.selectionLimit");
  const cells = value as FaceEmojiCell[];
  if (
    cells.some(
      (c) =>
        !c ||
        !/^[a-f0-9]{64}$/.test(c.blobSha256) ||
        !Number.isInteger(c.row) ||
        !Number.isInteger(c.column) ||
        c.row < 0 ||
        c.row > 3 ||
        c.column < 0 ||
        c.column > 3 ||
        (c.flipped !== undefined && typeof c.flipped !== "boolean"),
    )
  )
    throw new UiHttpError(400, "emoji.error.cell");
  return [
    ...new Map(
      cells.map((c) => [emojiCellKey(c), c]),
    ).values(),
  ];
}
export function parseIds(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > 256 ||
    value.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )
    throw new UiHttpError(400, "emoji.error.set");
  return [...new Set(value as number[])];
}
export function parseGroupId(value: unknown): number | null | undefined {
  return value === null || value === undefined ? value : parseIds([value])[0];
}
export function parseGroupIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.some((id) => !Number.isSafeInteger(id) || id <= 0))
    throw new UiHttpError(400, "emoji.error.groups");
  return [...new Set(value as number[])];
}
function groupGate(userId: number, groupId: number | undefined) {
  return groupId === undefined
    ? { sql: "NOT EXISTS(SELECT 1 FROM user_emoji_groups WHERE user_id=?)", args: [userId] }
    : { sql: "EXISTS(SELECT 1 FROM user_emoji_groups WHERE user_id=? AND id=?)", args: [userId, groupId] };
}
export async function createEmojiGroup(db: D1Database, userId: number) {
  const result = await db.prepare(`WITH RECURSIVE candidates(n) AS (
    SELECT 1 UNION ALL SELECT n+1 FROM candidates
    WHERE n<(SELECT COUNT(*)+1 FROM user_emoji_groups WHERE user_id=?)
  ) INSERT INTO user_emoji_groups(user_id,name,position)
    SELECT ?, '表情组'||MIN(n),
      (SELECT COALESCE(MAX(position),-1)+1 FROM user_emoji_groups WHERE user_id=?)
    FROM candidates WHERE NOT EXISTS(
      SELECT 1 FROM user_emoji_groups WHERE user_id=? AND name='表情组'||n
    )`).bind(userId, userId, userId, userId).run();
  return result.meta.last_row_id;
}
export async function renameEmojiGroup(db: D1Database, userId: number, id: number, value: unknown) {
  if (typeof value !== "string") throw new UiHttpError(400, "emoji.error.name");
  const name = value.trim().normalize("NFC");
  if (!name || [...name].length > 20 || name === "全部") throw new UiHttpError(400, "emoji.error.nameRule");
  const result = await db.prepare("UPDATE user_emoji_groups SET name=? WHERE user_id=? AND id=?").bind(name, userId, id).run();
  if (!result.meta.changes) throw new UiHttpError(409, "emoji.error.groupChanged");
}
export async function deleteEmojiGroup(db: D1Database, userId: number, id: number) {
  const result = await db.prepare("DELETE FROM user_emoji_groups WHERE user_id=? AND id=?").bind(userId, id).run();
  if (!result.meta.changes) throw new UiHttpError(409, "emoji.error.groupChanged");
}
function reorderIds(order: number[], ids: number[], beforeId: number | null): number[] | null {
  const selected = new Set(ids);
  const available = new Set(order);
  if (ids.some((id) => !available.has(id)) || (beforeId !== null && !available.has(beforeId))) return null;
  const before = beforeId === null ? order.length : order.indexOf(beforeId);
  const remaining = order.filter((id) => !selected.has(id));
  const index = order.slice(0, before).filter((id) => !selected.has(id)).length;
  remaining.splice(index, 0, ...order.filter((id) => selected.has(id)));
  return remaining;
}
export async function reorderEmojiGroup(db: D1Database, userId: number, id: number, beforeId: number | null) {
  const rows = await db.prepare("SELECT id FROM user_emoji_groups WHERE user_id=? ORDER BY position,id")
    .bind(userId).all<{ id: number }>();
  const order = reorderIds(rows.results.map((row) => row.id), [id], beforeId);
  if (!order) throw new UiHttpError(409, "emoji.error.groupChanged");
  const input = JSON.stringify(order);
  await db.prepare(`UPDATE user_emoji_groups SET position=(SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value=user_emoji_groups.id)
    WHERE user_id=? AND id IN(SELECT value FROM json_each(?))`).bind(input, userId, input).run();
}
export async function editEmojiGroupMemberships(db: D1Database, userId: number, ids: number[], includeGroupIds: number[], excludeGroupIds: number[]) {
  const included = new Set(includeGroupIds);
  if (excludeGroupIds.some((id) => included.has(id))) throw new UiHttpError(400, "emoji.error.overlap");
  const input = JSON.stringify(ids), targets = JSON.stringify([...includeGroupIds, ...excludeGroupIds]);
  const allowed = `(SELECT COUNT(*) FROM user_face_emojis WHERE user_id=? AND emoji_id IN(SELECT value FROM json_each(?)))=json_array_length(?)
    AND (SELECT COUNT(*) FROM user_emoji_groups WHERE user_id=? AND id IN(SELECT value FROM json_each(?)))=json_array_length(?)`;
  const args = [userId, input, input, userId, targets, targets];
  const valid = await db.prepare(`SELECT ${allowed} AS allowed`).bind(...args).first<{ allowed: number }>();
  if (!valid?.allowed) throw new UiHttpError(409, "emoji.error.membershipChanged");
  const statements: D1PreparedStatement[] = [];
  if (excludeGroupIds.length) statements.push(db.prepare(`DELETE FROM user_emoji_group_items WHERE user_id=?
    AND emoji_id IN(SELECT value FROM json_each(?)) AND group_id IN(SELECT value FROM json_each(?))`)
    .bind(userId, input, JSON.stringify(excludeGroupIds)));
  if (includeGroupIds.length) statements.push(db.prepare(`INSERT INTO user_emoji_group_items(user_id,emoji_id,group_id)
    SELECT ?,e.value,g.value FROM json_each(?) e CROSS JOIN json_each(?) g WHERE 1
    ON CONFLICT(user_id,emoji_id,group_id) DO NOTHING`).bind(userId, input, JSON.stringify(includeGroupIds)));
  if (statements.length) await db.batch(statements);
}
async function registerCells(db: D1Database, cells: FaceEmojiCell[]) {
  if (!cells.length) return [];
  const input = JSON.stringify(cells);
  const valid = await db
    .prepare(
      `SELECT count(*) AS n FROM json_each(?) j CROSS JOIN face_sheets fs ON fs.blob_sha256=json_extract(j.value,'$.blobSha256')
    CROSS JOIN blobs b ON b.sha256=fs.blob_sha256 WHERE fs.library_status='approved' AND b.status='active'
    AND json_extract(j.value,'$.row')*48<fs.height_px AND json_extract(j.value,'$.column')*48<fs.width_px`,
    )
    .bind(input)
    .first<{ n: number }>();
  if (valid?.n !== cells.length)
    throw new UiHttpError(400, "emoji.error.facesUnavailable");
  const result = await db.batch([
    db
      .prepare(
        `INSERT INTO face_emoji_refs(blob_sha256,cell_row,cell_column,width_px,height_px,flipped)
      SELECT fs.blob_sha256,json_extract(j.value,'$.row'),json_extract(j.value,'$.column'),fs.width_px,fs.height_px,COALESCE(json_extract(j.value,'$.flipped'),0)
      FROM json_each(?) j JOIN face_sheets fs ON fs.blob_sha256=json_extract(j.value,'$.blobSha256')
      WHERE 1 ON CONFLICT(blob_sha256,cell_row,cell_column,flipped) DO NOTHING`,
      )
      .bind(input),
    db
      .prepare(
        `SELECT e.id FROM json_each(?) j JOIN face_emoji_refs e ON e.blob_sha256=json_extract(j.value,'$.blobSha256')
      AND e.cell_row=json_extract(j.value,'$.row') AND e.cell_column=json_extract(j.value,'$.column') AND e.flipped=COALESCE(json_extract(j.value,'$.flipped'),0) ORDER BY CAST(j.key AS INTEGER)`,
      )
      .bind(input),
  ]);
  return (result[1].results as { id: number }[]).map((row) => row.id);
}
export async function addEmojis(
  db: D1Database,
  userId: number,
  cells: FaceEmojiCell[],
  groupId?: number | null,
) {
  if (groupId !== null) {
    const gate = groupGate(userId, groupId);
    const valid = await db.prepare(`SELECT ${gate.sql} AS allowed`).bind(...gate.args).first<{ allowed: number }>();
    if (!valid?.allowed) throw new UiHttpError(409, "emoji.error.groupUnavailable");
  }
  const ids = await registerCells(db, cells);
  await initializeLibrary(db, userId);
  const input = JSON.stringify(ids);
  const statements = [
    db
      .prepare(
        `UPDATE user_emoji_library_state SET activity=activity+1 WHERE user_id=?
          AND EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(
            SELECT 1 FROM user_face_emojis u WHERE u.user_id=user_emoji_library_state.user_id AND u.emoji_id=j.value))`,
      )
      .bind(userId, input),
    db
      .prepare(
        `INSERT INTO user_face_emojis(user_id,emoji_id,touched_at,position)
      SELECT s.user_id,j.value,s.activity,CAST(j.key AS INTEGER) FROM user_emoji_library_state s,json_each(?) j
      WHERE s.user_id=? AND NOT EXISTS(SELECT 1 FROM user_face_emojis mine WHERE mine.user_id=s.user_id AND mine.emoji_id=j.value)`,
      )
      .bind(input, userId),
  ];
  if (groupId != null) statements.push(db.prepare(`INSERT INTO user_emoji_group_items(user_id,emoji_id,group_id)
      SELECT u.user_id,u.emoji_id,? FROM user_face_emojis u
      WHERE u.user_id=? AND u.emoji_id IN(SELECT value FROM json_each(?))
      ON CONFLICT(user_id,emoji_id,group_id) DO NOTHING`).bind(groupId, userId, input));
  await db.batch(statements);
}
export async function removeEmojis(
  db: D1Database,
  userId: number,
  ids: number[],
  groupId?: number | null,
) {
  if (groupId != null) {
    const gate = groupGate(userId, groupId);
    const valid = await db.prepare(`SELECT ${gate.sql} AS allowed`).bind(...gate.args).first<{ allowed: number }>();
    if (!valid?.allowed) throw new UiHttpError(409, "emoji.error.groupChanged");
    await db.prepare(`DELETE FROM user_emoji_group_items WHERE user_id=? AND group_id=?
      AND emoji_id IN(SELECT value FROM json_each(?))`).bind(userId, groupId, JSON.stringify(ids)).run();
    return;
  }
  await db
    .prepare(
      "DELETE FROM user_face_emojis WHERE user_id=? AND emoji_id IN(SELECT value FROM json_each(?))",
    )
    .bind(userId, JSON.stringify(ids))
    .run();
}
export async function reorderEmoji(
  db: D1Database,
  userId: number,
  emojiIds: number[],
  beforeId: number | null,
) {
  if (!emojiIds.length) throw new UiHttpError(400, "emoji.error.pickSort");
  const rows = await db.prepare("SELECT emoji_id AS id FROM user_face_emojis WHERE user_id=? ORDER BY touched_at DESC,position,emoji_id")
    .bind(userId).all<{ id: number }>();
  const order = reorderIds(rows.results.map((row) => row.id), emojiIds, beforeId);
  if (!order) throw new UiHttpError(409, "emoji.error.libraryChanged");
  const input = JSON.stringify(order);
  await db.batch([
    db.prepare("UPDATE user_emoji_library_state SET activity=activity+1 WHERE user_id=?").bind(userId),
    db
      .prepare(
        `UPDATE user_face_emojis
      SET touched_at=(SELECT activity FROM user_emoji_library_state WHERE user_id=?),
        position=(SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value=user_face_emojis.emoji_id)
      WHERE user_id=? AND emoji_id IN(SELECT value FROM json_each(?))`,
      )
      .bind(userId, input, userId, input),
  ]);
}
export async function saveDefaults(
  db: D1Database,
  userId: number,
  cells: FaceEmojiCell[],
) {
  const ids = await registerCells(db, cells);
  await db.batch([
    db.prepare("DELETE FROM default_face_emojis"),
    db
      .prepare(
        "INSERT INTO default_face_emojis(emoji_id,position) SELECT value,CAST(key AS INTEGER) FROM json_each(?)",
      )
      .bind(JSON.stringify(ids)),
    db
      .prepare(
        "INSERT INTO auth_audit_logs(user_id,event_type,detail_json) VALUES(?,'emoji.defaults.update',?)",
      )
      .bind(userId, JSON.stringify({ ids })),
  ]);
}
export async function searchEmojiCharacters(
  db: D1Database,
  query: string,
  offset: number,
  categoryId: string | null = null,
) {
  return readCharacterPickerPage(db, query, offset, categoryId, true);
}
export async function emojiCategories(db: D1Database) {
  return readCharacterPickerCategories(db, true);
}
export async function characterSheets(
  db: D1Database,
  characterId: number,
  offset: number,
  focus = "",
) {
  const order =
    "cb.sort_order IS NULL,cb.sort_order,fs.source_order IS NULL,fs.source_order,fs.id";
  // Start with this character's bindings instead of scanning all approved sheets.
  const from = `FROM character_face_sheet_bindings cb
    CROSS JOIN face_sheets fs ON fs.id=cb.face_sheet_id
    CROSS JOIN blobs b ON b.sha256=fs.blob_sha256
    WHERE cb.character_id=? AND fs.library_status='approved' AND b.status='active' AND b.content_type_hint LIKE 'image/%'`;
  if (focus) {
    const target = await db
      .prepare(
        `SELECT position FROM (
      SELECT fs.blob_sha256,ROW_NUMBER() OVER(ORDER BY ${order})-1 AS position ${from}
    ) WHERE blob_sha256=?`,
      )
      .bind(characterId, focus)
      .first<{ position: number }>();
    if (target) offset = Math.floor(target.position / 24) * 24;
  }
  const rows = await db
    .prepare(
      `SELECT fs.id,fs.blob_sha256 AS blobSha256,fs.width_px AS width,fs.height_px AS height
    ${from} ORDER BY ${order} LIMIT 25 OFFSET ?`,
    )
    .bind(characterId, offset)
    .all<EmojiSheet>();
  return {
    items: rows.results.slice(0, 24),
    more: rows.results.length > 24,
    offset,
  };
}
export async function hotEmojis(db: D1Database, offset: number) {
  const rows = await db
    .prepare(
      `WITH uses AS (
    SELECT r.emoji_id,c.user_id,c.created_at FROM comment_face_emojis r JOIN comments c ON c.id=r.content_id
    JOIN comments root ON root.id=COALESCE(c.root_comment_id,c.id)
    JOIN users u ON u.id=c.user_id JOIN users ru ON ru.id=root.user_id
    WHERE c.status='published' AND root.status='published' AND u.status IN('active','deleted') AND ru.status IN('active','deleted')
      AND (EXISTS(SELECT 1 FROM public_works w WHERE w.id=c.work_id)
      OR EXISTS(SELECT 1 FROM creators cr WHERE cr.id=c.creator_id AND cr.public_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM characters ch WHERE ch.id=c.character_id)
      OR EXISTS(SELECT 1 FROM catalogs catalog WHERE catalog.id=c.catalog_id AND catalog.status='published'))
    UNION ALL SELECT r.emoji_id,p.user_id,p.created_at FROM forum_post_face_emojis r JOIN forum_public_posts p ON p.id=r.content_id
    UNION ALL SELECT r.emoji_id,c.user_id,c.created_at FROM forum_comment_face_emojis r JOIN forum_public_comments c ON c.id=r.content_id
    UNION ALL SELECT r.emoji_id,e.user_id,e.created_at FROM timeline_event_face_emojis r
      JOIN timeline_events e ON e.id=r.content_id JOIN users u ON u.id=e.user_id
      WHERE e.kind='status' AND e.hidden_at IS NULL AND u.status='active'
    UNION ALL SELECT r.emoji_id,t.user_id,t.created_at FROM timeline_reply_face_emojis r
      JOIN timeline_status_replies t ON t.id=r.content_id JOIN users reply_user ON reply_user.id=t.user_id
      JOIN timeline_events e ON e.id=t.event_id JOIN users event_user ON event_user.id=e.user_id
      WHERE t.hidden_at IS NULL AND reply_user.status='active'
        AND e.kind='status' AND e.hidden_at IS NULL AND event_user.status='active'
  ) SELECT MIN(e.id) AS id,COUNT(DISTINCT u.user_id) AS users FROM uses u JOIN available_face_emojis e ON e.id=u.emoji_id
    WHERE u.created_at>=datetime('now','-30 days') GROUP BY e.blob_sha256,e.cell_row,e.cell_column
    ORDER BY users DESC,MAX(u.created_at) DESC,MIN(e.id) LIMIT 49 OFFSET ?`,
    )
    .bind(offset)
    .all<{ id: number; users: number }>();
  const entries = rows.results.slice(0, 48);
  const emojis = await readEmojis(
    db,
    entries.map((r) => r.id),
  );
  return {
    items: emojis.map((e, i) => ({ ...e, users: entries[i].users })),
    more: rows.results.length > 48,
  };
}

/** Run in the content mutation's batch; source is gated by its write revision/owner. */
export function contentEmojiStatements(
  db: D1Database,
  kind: "comment" | "post" | "forumComment" | "timelineStatus" | "timelineReply",
  source: string,
  args: (string | number)[],
  body: string,
  userId: number,
  publish: boolean,
) {
  const table = {
    comment: "comment_face_emojis",
    post: "forum_post_face_emojis",
    forumComment: "forum_comment_face_emojis",
    timelineStatus: "timeline_event_face_emojis",
    timelineReply: "timeline_reply_face_emojis",
  }[kind];
  const ids = JSON.stringify(emojiIds(body));
  const statements = [
    db
      .prepare(
        `DELETE FROM ${table} WHERE content_id IN(${source}) AND emoji_id NOT IN(SELECT value FROM json_each(?))`,
      )
      .bind(...args, ids),
    db
      .prepare(
        `INSERT INTO ${table}(content_id,emoji_id) SELECT s.id,j.value FROM (${source}) s,json_each(?) j
      WHERE NOT EXISTS(SELECT 1 FROM ${table} r WHERE r.content_id=s.id AND r.emoji_id=j.value)`,
      )
      .bind(...args, ids),
  ];
  if (publish && ids !== "[]")
    statements.push(
      db
        .prepare(
          `UPDATE user_emoji_library_state SET activity=activity+1 WHERE user_id=? AND EXISTS(${source})`,
        )
        .bind(userId, ...args),
      db
        .prepare(
          `UPDATE user_face_emojis SET touched_at=(SELECT activity FROM user_emoji_library_state WHERE user_id=?),
      position=(SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value=emoji_id)
      WHERE user_id=? AND emoji_id IN(SELECT value FROM json_each(?)) AND EXISTS(${source})`,
        )
        .bind(userId, ids, userId, ids, ...args),
    );
  return statements;
}
