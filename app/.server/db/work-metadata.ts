import { normalizeSha256 } from "@/lib/sha256";
import { getD1 } from "@/app/.server/db/d1";
import type { AppRuntime } from "@/app/.server/runtime";
import { readValidatedImage } from "@/app/.server/storage/work-images";
import { HttpError } from "@/lib/http";
import { normalizeEntityName } from "@/lib/entity-name";
import { MAX_PUBLIC_TAGS, tagNameKey } from "@/lib/user-tags";

export function normalizeWorkTags(values: string[]): string[] {
  const tags = new Map<string, string>();
  for (const value of values) {
    const name = normalizeEntityName(value);
    const key = tagNameKey(name);
    if (name && key !== "viprpg" && !tags.has(key)) tags.set(key, name);
  }
  if (tags.size > MAX_PUBLIC_TAGS) throw new HttpError(400, `作品标签最多 ${MAX_PUBLIC_TAGS} 个。`);
  return [...tags.values()];
}

export function normalizeWorkMedia(cover: string, previews: string[], requireCover = true) {
  if (requireCover && !cover) throw new HttpError(400, "作品必须指定一张封面");
  if (typeof cover !== "string" || !Array.isArray(previews) || [...cover ? [cover] : [], ...previews].some((hash) => typeof hash !== "string" || !/^[a-f0-9]{64}$/i.test(hash.trim())))
    throw new HttpError(400, "封面或预览图哈希不合法");
  const coverBlobSha256 = cover ? normalizeSha256(cover) : "";
  return {
    coverBlobSha256,
    previewBlobSha256s: [...new Set(previews.map(normalizeSha256))].filter((hash) => hash !== coverBlobSha256),
  };
}

export async function validateWorkMedia(runtime: AppRuntime, hashes: string[]) {
  const uniqueHashes = [...new Set(hashes)];
  if (!uniqueHashes.length) return;
  const { results } = await getD1(runtime)
    .prepare(
      `SELECT h.value AS sha256,
         EXISTS(SELECT 1 FROM blobs b WHERE b.sha256=h.value AND b.status='active') AS active,
         EXISTS(SELECT 1 FROM media_assets ma WHERE ma.blob_sha256=h.value) AS verified
       FROM json_each(?) h`,
    )
    .bind(JSON.stringify(uniqueHashes))
    .all<{ sha256: string; active: number; verified: number }>();
  for (const row of results ?? []) {
    if (!row.active) throw new HttpError(400, "图片对象不存在或不可用");
    if (!row.verified) await readValidatedImage(runtime, row.sha256);
  }
}

export function workMediaStatements(database: D1Database, workId: number, cover: string, previews: string[]) {
  const media = normalizeWorkMedia(cover, previews, false);
  return [
    database.prepare("DELETE FROM work_media_assets WHERE work_id=?").bind(workId),
    ...[media.coverBlobSha256, ...media.previewBlobSha256s].filter(Boolean).flatMap((hash, index) => [
      database.prepare("INSERT OR IGNORE INTO media_assets(blob_sha256) VALUES(?)").bind(hash),
      database.prepare("INSERT INTO work_media_assets(work_id,media_asset_id,sort_order,role) SELECT ?,id,?,? FROM media_assets WHERE blob_sha256=?")
        .bind(workId, index, hash === media.coverBlobSha256 ? "cover" : "preview", hash),
    ]),
  ];
}

// A full editable set is independent of provenance. Keep provenance on unchanged rows.
export function workTagStatements(database: D1Database, workId: number, tags: string[], source: "admin" | "uploader") {
  tags = normalizeWorkTags(tags);
  return [
    database.prepare(`DELETE FROM work_tags WHERE work_id=? AND tag_name NOT IN
      (SELECT value FROM json_each(?))`)
      .bind(workId, JSON.stringify(tags)),
    ...tags.flatMap((tag, sortOrder) => [
      database.prepare("INSERT OR IGNORE INTO tags(name,namespace) VALUES(?,'other')").bind(tag),
      database.prepare(`INSERT INTO work_tags(work_id,tag_name,source,sort_order)
        SELECT ?,name,?,? FROM tags WHERE name=? COLLATE NOCASE
        ON CONFLICT(work_id,tag_name) DO UPDATE SET sort_order=excluded.sort_order`)
        .bind(workId, source, sortOrder, tag),
    ]),
  ];
}
