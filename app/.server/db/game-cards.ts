import { getD1 } from "./d1";
import { deriveWorkDistribution } from "./work-distribution";
import { isHttpUrl } from "../http/safe-url";
import { sharedArchivePlayerSql } from "../resources/archive-player";
import { memoizeRequest, type AppRuntime } from "../runtime";
import { viewCounts } from "../views/service";
import type { GameCardSummary, GameLibrarySummary } from "@/lib/dto/db/game-library";

export type CardRow = {
  id: number;
  original_title: string;
  chinese_title: string | null;
  original_release_date: string | null;
  engine_family: string;
  language: string;
  cover_blob_sha256: string | null;
  current_archive_version_id: number | null;
  current_archive_manifest: string | null;
  uses_shared_player: number | null;
  embedded_player_size_bytes: number | null;
  total_size_bytes: number | null;
  download_link_count: number;
  legacy_player_count: number;
  comment_count: number;
  favorite_count: number;
};

export type LibraryRow = CardRow & { genre: string | null; external_download_url: string | null };

export function legacyPlayCountSql(): string {
  return `(SELECT COUNT(*) FROM user_work_entries e WHERE e.work_id=w.id AND e.last_played_at IS NOT NULL) AS legacy_player_count`;
}

export function workCountsSql(): string {
  return `${legacyPlayCountSql()},
    (SELECT COUNT(*) FROM published_comments c WHERE c.work_id=w.id) AS comment_count,
    (SELECT COUNT(*) FROM user_work_entries e JOIN users u ON u.id=e.user_id
     WHERE e.work_id=w.id AND e.favorited_at IS NOT NULL AND u.status='active') AS favorite_count`;
}

export function cardColumnsSql(includeCounts = true): string {
  return `w.id,w.original_title,w.chinese_title,w.original_release_date,
    w.engine_family,w.language,av.id AS current_archive_version_id,av.manifest_sha256 AS current_archive_manifest,
    av.uses_shared_player,av.embedded_player_size_bytes,av.total_size_bytes,
    ${includeCounts ? workCountsSql() : "0 AS legacy_player_count,0 AS comment_count,0 AS favorite_count"},
    (SELECT ma.blob_sha256 FROM work_media_assets wma
     JOIN media_assets ma ON ma.id=wma.media_asset_id
     WHERE wma.work_id=w.id AND wma.role='cover' ORDER BY wma.sort_order LIMIT 1) AS cover_blob_sha256,
    (SELECT COUNT(*) FROM work_external_links wel
      WHERE wel.work_id=w.id AND wel.link_type='download_page') AS download_link_count`;
}

export async function hydrateCards(runtime: AppRuntime, rows: CardRow[], includeCounts = true): Promise<GameCardSummary[]> {
  if (!rows.length) return [];
  if (!includeCounts) {
    const playerSize = await sharedPlayerSize(runtime, rows);
    return rows.map((row) => mapCardRow(row, playerSize, 0, 0));
  }
  const ids = rows.map((row) => row.id);
  const [playerSize, counts, plays] = await Promise.all([
    sharedPlayerSize(runtime, rows),
    viewCounts(runtime, "work", ids),
    viewCounts(runtime, "play", ids,
      Object.fromEntries(rows.map((row) => [row.id, row.legacy_player_count]))),
  ]);
  return rows.map((row) => mapCardRow(row, playerSize, counts[row.id], plays[row.id]));
}

export function mapLibraryRow(row: LibraryRow, playerSize: number | null, creators: GameLibrarySummary["creators"]) {
  return {
    ...cardMetadata(row, playerSize),
    genre: row.genre,
    currentArchiveVersionId: row.current_archive_version_id,
    currentArchiveManifest: row.current_archive_manifest,
    externalDownloadUrl: isHttpUrl(row.external_download_url) ? row.external_download_url : null,
    creators,
  };
}

function mapCardRow(row: CardRow, playerSize: number | null, viewCount: number, playerCount: number): GameCardSummary {
  return { ...cardMetadata(row, playerSize), viewCount, playerCount, commentCount: row.comment_count, favoriteCount: row.favorite_count };
}

function cardMetadata(row: CardRow, playerSize: number | null) {
  return {
    id: row.id,
    originalTitle: row.original_title,
    chineseTitle: row.chinese_title,
    originalReleaseDate: row.original_release_date,
    engineFamily: row.engine_family,
    language: row.language,
    coverBlobSha256: row.cover_blob_sha256,
    totalSizeBytes: row.total_size_bytes ?? 0,
    embeddedPlayerSizeBytes: row.embedded_player_size_bytes ?? 0,
    downloadSizeBytes: row.current_archive_version_id === null
      || (row.uses_shared_player === 1 && playerSize === null)
      ? null : (row.total_size_bytes ?? 0) + (row.uses_shared_player === 1 ? playerSize! : 0),
    distribution: deriveWorkDistribution({
      hasCurrentArchive: row.current_archive_version_id !== null,
      downloadLinkCount: row.download_link_count,
    }),
  };
}

export async function sharedPlayerSize(runtime: AppRuntime, rows: Pick<CardRow, "uses_shared_player">[]): Promise<number | null> {
  if (!rows.some((row) => row.uses_shared_player === 1)) return 0;
  return memoizeRequest(runtime, "shared-player-size", () => getD1(runtime)
    .prepare(`SELECT size_bytes FROM (${sharedArchivePlayerSql()}) WHERE format='exe' AND storage_status='ready'`)
    .first<number>("size_bytes").catch(() => null));
}
