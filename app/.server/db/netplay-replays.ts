import { getRecordedReplayStart, netplayRecordingKey } from "@/app/.server/db/netplay-recordings";
import { indexNetplayReplay } from "@/app/.server/db/netplay-replay-index";
import type { AppRuntime } from "@/app/.server/runtime";
import { getUserAvatarSrc } from "@/lib/user-profile";
import type { RecordingBatch } from "../../../scripts/netplay-recording.mjs";

export const REPLAY_PAGE_SIZE = 5;
export const REPLAY_SUMMARY_PAGES = 15;

type ReplayRow = {
  id: string; started_at: number; favorite: number;
  first_toy: number | null; second_toy: number | null;
  first_user_id: number | null; second_user_id: number | null;
  first_name: string; first_avatar: string | null; first_archive: number | null;
  second_name: string; second_avatar: string | null; second_archive: number | null;
  viewer_seat: 1 | 2 | null;
  terminal: string; start_json: string | null; revision: string; ruleset: string | null;
};

const replayColumns = `m.match_id AS id,m.started_at,m.terminal_json AS terminal,m.revision,
    (f.match_id IS NOT NULL) AS favorite,
    a.user_id AS first_user_id,b.user_id AS second_user_id,
    CASE WHEN ta.user_id IS NULL THEN a.display_name ELSE COALESCE(ta.nickname,ua.display_name) END AS first_name,
    COALESCE(ta.avatar_sha256,ua.avatar_blob_sha256) AS first_avatar,ta.user_id AS first_toy,a.archive_version_id AS first_archive,
    CASE WHEN tb.user_id IS NULL THEN b.display_name ELSE COALESCE(tb.nickname,ub.display_name) END AS second_name,
    COALESCE(tb.avatar_sha256,ub.avatar_blob_sha256) AS second_avatar,tb.user_id AS second_toy,b.archive_version_id AS second_archive,
    CASE WHEN a.user_id=?1 THEN 1 WHEN b.user_id=?1 THEN 2 END AS viewer_seat`;
const replaySeats = `JOIN netplay_match_seats a ON a.match_id=m.match_id AND a.seat=1
  JOIN netplay_match_seats b ON b.match_id=m.match_id AND b.seat=2`;
const replayViewerJoins = `LEFT JOIN users ua ON ua.id=a.user_id
  LEFT JOIN users ub ON ub.id=b.user_id
  LEFT JOIN toy_user_profiles ta ON ta.user_id=a.user_id
  LEFT JOIN toy_user_profiles tb ON tb.user_id=b.user_id
  LEFT JOIN netplay_replay_favorites f ON f.user_id=?1 AND f.match_id=m.match_id`;
const availableReplay = `NOT EXISTS (
  SELECT 1 FROM netplay_replay_recovery r WHERE r.match_id=m.match_id AND r.variables_json IS NULL
)`;
const recordedRuleset = "COALESCE(json_extract(recorded.room_json, '$.ruleset'), '1.1.0')";
const recordedMatch = "JOIN netplay_matches recorded ON recorded.id=m.match_id";

function replaySummary(row: ReplayRow, language: string) {
  const terminal = JSON.parse(row.terminal) as unknown;
  if (!Array.isArray(terminal) || terminal.length !== 3 || !terminal.every(Number.isSafeInteger) ||
      terminal[0] < 1 || terminal[0] > 216000 || terminal[1] < 0 || terminal[2] < 0) return null;
  const start = row.start_json ? JSON.parse(row.start_json) as Pick<Start, "map" | "fighters" | "rounds" | "blind"> : undefined;
  const displayName = (name: string, userId: number | null) =>
    language === "ja" && userId === null ? name.replace(/^访客 ([0-9a-f]{4})$/, "ゲスト $1") : name;
  return {
    id: row.id, startedAt: row.started_at, favorite: !!row.favorite,
    players: [
      { name: displayName(row.first_name, row.first_user_id), avatar: row.first_toy && row.first_avatar ? `/api/toy/gyokuro-netplay/portrait/${row.first_avatar}` : getUserAvatarSrc(row.first_avatar) },
      { name: displayName(row.second_name, row.second_user_id), avatar: row.second_toy && row.second_avatar ? `/api/toy/gyokuro-netplay/portrait/${row.second_avatar}` : getUserAvatarSrc(row.second_avatar) },
    ],
    terminal: terminal as [number, number, number],
    viewerSeat: row.viewer_seat,
    fighters: start?.fighters ?? null,
    start, revision: row.revision,
    ...(row.ruleset ? { ruleset: row.ruleset } : {}),
    archives: [row.first_archive, row.second_archive],
  };
}

// Only public-scope ordering is reusable. No player, account or favorite data
// lives here. Each D1 read checks the revision again before using these serials.
const versionPages = new Map<string, { generation: number; snapshot: number; serials: number[] }>();

export async function listNetplayReplays(
  runtime: AppRuntime, userId: number | null, space: number | null, page: number, favorites: boolean, scope: "mine" | "all",
  language: string, pageCount = 1, snapshot: number | null = null, ruleset?: string, relatedSpaces: number[] | null = null,
  workId: number | null = null, fighters?: number[], bySeat = false,
) {
  const pageSize = fighters ? 4 : REPLAY_PAGE_SIZE;
  const firstFighter = "json_extract(m.start_json,'$.fighters[0]')";
  const secondFighter = "json_extract(m.start_json,'$.fighters[1]')";
  // Match the viewerSeat projection, including when the viewer occupied seat 2.
  const matchup = bySeat
    ? `AND (?10=0 OR (CASE WHEN a.user_id=?1 THEN ${firstFighter} ELSE ${secondFighter} END)=?10)
       AND (?11=0 OR (CASE WHEN a.user_id=?1 THEN ${secondFighter} ELSE ${firstFighter} END)=?11)`
    : fighters?.length === 2
      ? `AND ((${firstFighter}=?10 AND ${secondFighter}=?11) OR (${firstFighter}=?11 AND ${secondFighter}=?10))`
      : fighters?.length ? `AND ?10 IN (${firstFighter},${secondFighter})` : "";
  // The list and detail screens need the matchup, not the RNG state or recovery variables.
  const summary = pageCount === REPLAY_SUMMARY_PAGES;
  const startColumn = summary
    ? "json_remove(m.start_json,'$.rng','$.variables','$.seed','$.maniacSeed') AS start_json"
    : "m.start_json";
  // Start with the narrowest available index. Keep SQLite from putting a
  // date scan inside the version loop or reading large opening states per row.
  const personal = favorites || scope === "mine";
  const chronological = !personal && !ruleset && !matchup;
  const accountMatches = favorites
    ? "SELECT match_id FROM netplay_replay_favorites WHERE user_id=?1"
    : "SELECT DISTINCT match_id FROM netplay_match_seats WHERE user_id=?1";
  const catalog = personal
    ? `(${accountMatches}) selected CROSS JOIN netplay_replay_catalog m INDEXED BY replay_stats_by_match
         ON m.match_id=selected.match_id ${ruleset ? `CROSS ${recordedMatch}` : ""}`
    : ruleset
      ? `netplay_matches recorded INDEXED BY replay_stats_by_ruleset
         CROSS JOIN netplay_replay_catalog m INDEXED BY replay_stats_by_match ON m.match_id=recorded.id`
      : `netplay_replay_catalog m INDEXED BY ${matchup ? "replay_stats_by_match" : "netplay_replay_catalog_by_date"}`;
  const snapshotSql = "COALESCE(?3,(SELECT MAX(serial) FROM netplay_replay_catalog))";
  const key = JSON.stringify([space, relatedSpaces, workId, ruleset, favorites, scope, personal ? userId : null, ...(fighters ?? [])]);
  const limit = pageSize * pageCount, offset = page * pageSize;
  const versionKey = summary && !personal && ruleset && !matchup && workId !== null
    ? runtime.origin + key : undefined;
  const cacheOrder = versionKey !== undefined && snapshot === null;
  const order = versionKey && versionPages.get(versionKey);
  if (order && (snapshot === null || order.snapshot === snapshot) && offset < order.serials.length) {
    const serials = order.serials.slice(offset, offset + limit);
    const { results } = await runtime.db.prepare(`SELECT ${replayColumns},${startColumn},?3 AS ruleset
      FROM public_document_revision rev CROSS JOIN json_each(?2) ids
      CROSS JOIN netplay_replay_catalog m ON m.serial=ids.value
      ${replaySeats} ${replayViewerJoins}
      WHERE rev.id=1 AND rev.replay_revision=?4
      ORDER BY ids.key`).bind(userId, JSON.stringify(serials), ruleset, order.generation).all<ReplayRow>();
    if (results.length === serials.length) {
      const total = order.serials.length, pages = Math.ceil(total / pageSize);
      const entries = results.map(row => replaySummary(row, language)).filter(Boolean);
      return { entries, more: page + 1 < pages, pages, total, snapshot: order.snapshot };
    }
    versionPages.delete(versionKey);
  }
  const { results } = await runtime.db.prepare(`WITH
    clock AS MATERIALIZED (SELECT replay_revision AS generation,${snapshotSql} AS snapshot FROM public_document_revision WHERE id=1),
    cached AS MATERIALIZED (SELECT total FROM netplay_replay_page_counts n,clock
      WHERE n.filter_key=?9 AND n.generation=clock.generation AND n.snapshot=clock.snapshot),
    editions AS MATERIALIZED (
      SELECT id FROM works WHERE netplay_space_id=?2 OR netplay_space_id IN (SELECT value FROM json_each(?6))
      UNION SELECT work_id FROM work_netplay_slot_bindings WHERE space_id=?2 OR space_id IN (SELECT value FROM json_each(?6))
      UNION SELECT ?7
    ),
    eligible AS ${chronological ? "NOT MATERIALIZED" : "MATERIALIZED"} (
      SELECT m.match_id AS id,m.started_at,m.serial
      FROM ${catalog}
      CROSS JOIN netplay_match_seats a ON a.match_id=m.match_id AND a.seat=1
      CROSS JOIN netplay_match_seats b ON b.match_id=m.match_id AND b.seat=2
      WHERE m.serial<=(SELECT snapshot FROM clock) AND ${availableReplay}
        ${ruleset ? `AND (${recordedRuleset})=?8` : ""}
        ${matchup}
        AND (?2 IS NULL AND ?7 IS NULL OR a.work_id IN editions OR b.work_id IN editions)
    ),
    totals AS MATERIALIZED (
      SELECT EXISTS(SELECT 1 FROM cached) AS reused, COALESCE((SELECT total FROM cached),(SELECT COUNT(*) FROM eligible)) AS total
    ),
    page AS MATERIALIZED (
      SELECT id,started_at FROM eligible ORDER BY started_at DESC,id DESC LIMIT ?4 OFFSET ?5
    )
    SELECT ${replayColumns},${startColumn},${ruleset ? "?8" : relatedSpaces !== null ? recordedRuleset : "NULL"} AS ruleset,
      ${cacheOrder ? `CASE WHEN page.id=(SELECT id FROM page LIMIT 1) AND totals.total BETWEEN ?4+1 AND 16384
        THEN (SELECT json_group_array(serial) FROM (SELECT serial FROM eligible ORDER BY started_at DESC,id DESC))
        END AS serials,` : ""}
      clock.generation,clock.snapshot,totals.reused,totals.total
    FROM page CROSS JOIN clock CROSS JOIN totals JOIN netplay_replay_catalog m ON m.match_id=page.id
    ${replaySeats} ${replayViewerJoins}
    ${!ruleset && relatedSpaces !== null ? recordedMatch : ""}
    ORDER BY page.started_at DESC,page.id DESC`)
    .bind(userId, space, snapshot, limit, offset, JSON.stringify(relatedSpaces), workId, ruleset ?? null, chronological ? key : null, ...(fighters ?? []))
    .all<ReplayRow & { total: number; snapshot: number; generation: number; reused: number; serials?: string | null }>();
  const first = results[0];
  if (cacheOrder && first?.serials) {
    const { generation, snapshot, serials } = first;
    versionPages.set(versionKey, { generation, snapshot, serials: JSON.parse(serials) });
    if (versionPages.size > 16) versionPages.delete(versionPages.keys().next().value!);
  }
  if (chronological && first && !first.reused) {
    // The generation is checked inside every read, including reads from another isolate.
    runtime.execution.waitUntil(runtime.db.prepare(`INSERT INTO netplay_replay_page_counts(filter_key,generation,snapshot,total)
      VALUES(?,?,?,?) ON CONFLICT(filter_key) DO UPDATE SET generation=excluded.generation,snapshot=excluded.snapshot,total=excluded.total
      WHERE (excluded.generation,excluded.snapshot) >= (netplay_replay_page_counts.generation,netplay_replay_page_counts.snapshot)`)
      .bind(key, first.generation, first.snapshot, first.total).run().catch(error => console.error("Replay count store failed", error)));
  }
  const total = results[0]?.total ?? 0;
  const pages = Math.ceil(total / pageSize);
  const entries = await Promise.all(results.map(async row => {
    const entry = replaySummary(row, language);
    // For old rows without a start, the game already requests detail on selection.
    if (!summary && entry && !entry.start) {
      const replay = await readNetplayReplay(runtime, entry.id, entry.terminal, false);
      if (replay) {
        entry.start = replay.start;
        entry.fighters = replay.start.fighters;
      }
    }
    return entry;
  }));
  return { entries: entries.filter(Boolean), more: page + 1 < pages, pages, ...(fighters || summary ? { total } : {}), snapshot: results[0]?.snapshot ?? snapshot ?? 0 };
}

export async function getNetplayReplay(runtime: AppRuntime, userId: number | null, space: number | null, id: string, language: string, ruleset?: string, relatedSpaces: number[] | null = null, workId: number | null = null) {
  const row = await runtime.db.prepare(`SELECT ${replayColumns},m.start_json,${relatedSpaces !== null ? recordedRuleset : "NULL"} AS ruleset FROM netplay_replay_catalog m
    ${replaySeats} ${replayViewerJoins}
    ${relatedSpaces !== null ? recordedMatch : ""}
    WHERE m.match_id=?3 ${ruleset ? `AND (${recordedRuleset})=?6` : ""} AND ${availableReplay}
      AND (?2 IS NULL AND ?5 IS NULL OR EXISTS (SELECT 1 FROM netplay_match_seats seat JOIN works w ON w.id=seat.work_id
        WHERE seat.match_id=m.match_id AND (w.id=?5 OR w.netplay_space_id=?2
          OR w.netplay_space_id IN (SELECT value FROM json_each(?4))
          OR EXISTS (SELECT 1 FROM work_netplay_slot_bindings b WHERE b.work_id=w.id
            AND (b.space_id=?2 OR b.space_id IN (SELECT value FROM json_each(?4)))))))`)
    .bind(userId, space, id, JSON.stringify(relatedSpaces), workId, ...(ruleset ? [ruleset] : [])).first<ReplayRow>();
  return row ? replaySummary(row, language) : null;
}

export async function setNetplayReplayFavorite(runtime: AppRuntime, userId: number, id: string, favorite: boolean) {
  await runtime.db.prepare(favorite
    ? "INSERT OR IGNORE INTO netplay_replay_favorites(user_id,match_id) VALUES (?,?)"
    : "DELETE FROM netplay_replay_favorites WHERE user_id=? AND match_id=?").bind(userId, id).run();
}

type Start = NonNullable<ReturnType<typeof getRecordedReplayStart>> & {
  variables?: [number, number][];
};
type ReplayStorage = Pick<AppRuntime, "db" | "env">;

export async function readNetplayReplay(runtime: ReplayStorage, id: string, terminal: [number, number, number], includeFrames: boolean, revision?: string) {
  const bucket = runtime.env.ARCHIVE_BUCKET;
  const object = revision ? `netplay-replays/v1/${id}/${revision}.json` : null;
  if (includeFrames && object) {
    const prepared = await bucket.get(object);
    if (prepared) return prepared.json<{ version: number; start: Start; frames: number[] }>();
  }
  const { results } = await runtime.db.prepare("SELECT seat,seq FROM netplay_match_chunks WHERE match_id=? ORDER BY seat,seq")
    .bind(id).all<{ seat: number; seq: number }>();
  const tracks = [new Map<number, number>(), new Map<number, number>()];
  let start: Start | undefined;
  let blind: boolean | undefined;
  let blindConflict = false;
  const chunks = includeFrames ? results : results.filter(chunk => chunk.seq === 0);
  for (let offset = 0; offset < chunks.length; offset += 6) {
    const batch = chunks.slice(offset, offset + 6);
    const segments = await Promise.all(batch.map(async ({ seat, seq }) =>
      (await bucket.get(netplayRecordingKey(id, seat, seq)))?.json<RecordingBatch["events"]>()));
    for (const [index, events] of segments.entries()) {
      if (!events) return;
      const chunk = batch[index];
      if (chunk.seq === 0) {
        const value = getRecordedReplayStart(events);
        if (!value) return;
        const { seed, map, fighters, rounds, maniacSeed, rng } = value;
        if (start && (start.seed !== seed || start.map !== map || start.rounds !== rounds ||
            start.maniacSeed !== maniacSeed || start.rng !== rng || fighters.some((fighter, i) => fighter !== start!.fighters[i]))) return;
        start ??= { seed, map, fighters, rounds, maniacSeed, rng, blind: undefined };
        if (value.blind !== undefined) {
          blindConflict ||= blind !== undefined && blind !== value.blind;
          blind = value.blind;
        }
      }
      if (!includeFrames) continue;
      for (const [type, frame, mask] of events) {
        if (type !== "local" && type !== "remote") continue;
        if (typeof frame !== "number" || !Number.isInteger(frame) || frame < 1 ||
            typeof mask !== "number" || !Number.isInteger(mask) || mask < 0 || mask > 255) return;
        if (frame > terminal[0]) continue;
        const track = tracks[type === "local" ? chunk.seat - 1 : 2 - chunk.seat];
        const prior = track.get(frame);
        if (prior !== undefined && prior !== mask) return;
        track.set(frame, mask);
      }
    }
  }
  if (!start) return;
  if (!blindConflict) start.blind = blind;
  const frames = [0];
  if (includeFrames) {
    for (let i = 1; i <= terminal[0]; ++i) {
      const a = tracks[0].get(i), b = tracks[1].get(i);
      if (a === undefined || b === undefined) return;
      frames.push(a | (b << 8));
    }
    const restored = await runtime.db.prepare(
      "SELECT variables_json FROM netplay_replay_recovery WHERE match_id=?",
    ).bind(id).first<string>("variables_json");
    if (restored) start.variables = JSON.parse(restored) as NonNullable<Start["variables"]>;
  }
  if (includeFrames && object) {
    await bucket.put(object, JSON.stringify({ version: 1, start, frames }), {
      httpMetadata: { contentType: "application/json" },
    });
  }
  await runtime.db.prepare("UPDATE netplay_replay_catalog SET start_json=? WHERE match_id=? AND start_json IS NULL")
    .bind(JSON.stringify({ ...start, variables: undefined }), id).run();
  return { version: 1, start, frames: includeFrames ? frames : undefined };
}

export async function prepareNetplayReplay(
  runtime: ReplayStorage & { execution: Pick<AppRuntime["execution"], "waitUntil"> }, id: string,
) {
  const replay = await indexNetplayReplay(runtime, id);
  if (replay) runtime.execution.waitUntil(
    readNetplayReplay(runtime, id, JSON.parse(replay.terminal_json), true, replay.revision)
      .catch(error => console.error("netplay_replay_prepare_failed", id, error)),
  );
}
