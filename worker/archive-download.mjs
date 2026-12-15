import { blobKey, corePackKey } from "../lib/archive/object-keys.ts";
import { compareManifestFiles, toDosDateTime } from "../lib/archive/web-play-zip.ts";
import { loadManifest, resolveWebPlayRevision } from "../app/.server/storage/web-play-revision.ts";
import { HttpError, json as jsonResponse } from "../lib/http.ts";
import { unzipSync } from "fflate";
import { downloadCacheMaxBytes, downloadZipBuilderVersion, downloadSubrequestLimit, downloadSubrequestReserve } from "../lib/archive/download.ts";
import { artifactCrc32, assertSharedPlayerObject, getSharedArchivePlayer } from "../app/.server/resources/archive-player.ts";
import {
  shouldSkipWebPlayLocalWrite,
} from "../lib/archive/web-play-local-policy.ts";
import { webPlayDownloadProfile, legacyWebPlayDownloadProfile, downloadWithoutPlayerProfile, shouldSkipWebPlayDownloadFile } from "../lib/archive/web-play-download-policy.ts";
import {
  hotDownloadCache, readDownloadCache, createCachedDownloadStream, webPlayCacheSource,
  planDownloadBlocks, selectDownloadBlocks, openDownloadBlock, commitDownloadBlock, smallBlobBytes, pumpSegment,
} from "./download-cache.mjs";
import { loadRequestSession } from "../app/.server/auth/request-auth.ts";
import { workReadCondition } from "../app/.server/db/work-visibility.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const localFileHeaderSignature = 0x04034b50;
const centralDirectorySignature = 0x02014b50;
const endOfCentralDirectorySignature = 0x06054b50;
const zipFlagUtf8 = 0x0800;
const zipMethodStore = 0;
const zipVersion20 = 20;
const uint16Max = 0xffff;
const uint32Max = 0xffffffff;
// Bound the window including the current entry, not just pending open calls.
// Six passed the staging 4/5/6 cold-download comparison with cache writes enabled.
const zipEntryOpenPrefetch = 6;
const zipWriteBufferBytes = 64 * 1024;
const blobReadCacheMaxEntryBytes = 2 * 1024 * 1024;
const blobReadCacheMaxTotalBytes = 64 * 1024 * 1024;
// Cache only immutable layout metadata. R2 streams and promises remain request-local.
const zipLayoutCaches = new WeakMap();
const zipLayoutCacheMaxBytes = 8 * 1024 * 1024;
const productionOrigin = "https://viprpg.org";
const downloadExposedHeaders = "Accept-Ranges, Content-Disposition, Content-Length, Content-Range, ETag, X-Archive-Version-Id, X-Manifest-SHA256, X-Estimated-R2-Get-Count, X-Download-Cache, X-Download-Cache-Tier, X-Download-Zip-Builder, X-Player-SHA256";

export async function maybeHandleArchiveDownload(request, env, ctx) {
  const access = { restricted: false };
  const response = await handleArchiveDownload(request, env, ctx, access);
  if (response && access.restricted) {
    response.headers.set("Cache-Control", "private, no-store, no-transform");
    response.headers.set("Vary", "Cookie");
    response.headers.delete("Access-Control-Allow-Origin");
    response.headers.delete("Access-Control-Expose-Headers");
  }
  if (response && (response.status === 200 || response.status === 206) &&
      !access.restricted && env.APP_ORIGIN === productionOrigin) {
    const url = new URL(request.url);
    if (url.origin === productionOrigin && /^\/api\/archive-versions\/\d+\/download\/?$/.test(url.pathname)) {
      // Every response here already passed the public publication check.
      // Cross-origin delivery never relies on cookies or exposes private data.
      response.headers.set("Access-Control-Allow-Origin", "*");
      response.headers.set("Access-Control-Expose-Headers", downloadExposedHeaders);
    }
  }
  return response;
}

async function handleArchiveDownload(request, env, ctx, access) {
  const startedAt = Date.now();
  const url = new URL(request.url);
  const match = /^\/api\/archive-versions\/(\d+)\/(download|kai-import|file-index)\/?$/.exec(url.pathname);

  if (!match) {
    return null;
  }
  const importHeaders = { "Cache-Control": "no-store" };

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", {
      status: 405,
      headers: {
        ...importHeaders,
        Allow: "GET, HEAD",
      },
    });
  }

  const profile = match[2] === "download" ? url.searchParams.get("profile") : null;
  if (profile !== null && profile !== webPlayDownloadProfile && profile !== legacyWebPlayDownloadProfile && profile !== downloadWithoutPlayerProfile) {
    return new Response(request.method === "HEAD" ? null : "Unsupported download profile", {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    });
  }

  let record = null;
  let cacheKey = null;
  let player = null;
  const metrics = { r2GetCount: 0, cachedBytes: 0 };
  const bucket = {
    get(...args) { metrics.r2GetCount += 1; return env.ARCHIVE_BUCKET.get(...args); },
    head(...args) { return env.ARCHIVE_BUCKET.head(...args); },
  };

  try {
    record = await getDownloadRecord(env.DB, Number(match[1]), request);
    access.restricted = record?.restricted === true;

    if (!record) {
      return request.method === "HEAD"
        ? new Response(null, { status: 404, headers: importHeaders })
        : jsonResponse({ ok: false, error: "Archive version not found" }, { status: 404, headers: importHeaders });
    }

    record.webPlayRevision = await resolveWebPlayRevision(env.DB, bucket, record.id, record.manifestSha256,
      record.previousManifest, record.webPlayRevision);
    const requestedManifest = url.searchParams.get("manifest");
    if (requestedManifest && requestedManifest !== record.manifestSha256) {
      const equivalent = profile === webPlayDownloadProfile && (requestedManifest === record.webPlayRevision ||
        await env.DB.prepare("SELECT 1 FROM archive_web_play_revisions WHERE archive_version_id=? AND manifest_sha256=? AND web_play_revision=?")
          .bind(record.id, requestedManifest, record.webPlayRevision).first());
      if (!equivalent) return new Response(null, { status: 409, headers: importHeaders });
    }
    if (match[2] === "kai-import") {
      return await kaiImportMetadata(request, env.ARCHIVE_BUCKET, record);
    }
    if (match[2] === "file-index") {
      const manifest = await loadManifest(bucket, record.manifestSha256);
      const layout = prepareZipLayout(buildZipEntries(manifest.files.filter(file => !shouldSkipWebPlayDownloadFile(file.path))));
      const files = layout.entries.filter(file => !shouldSkipWebPlayLocalWrite(file.path))
        .map(({ path, size, crc32, dataStart }) => ({ path, size, crc32, offset: dataStart }));
      if (request.method === "HEAD") return new Response(null, { headers: { ...importHeaders, "Content-Type": "application/json" } });
      return jsonResponse({ ok: true, schema: 1, archiveVersionId: record.id, workId: record.workId,
        manifestSha256: record.manifestSha256, zipSize: layout.size,
        etag: downloadEtag(record, webPlayDownloadProfile), files }, { headers: importHeaders });
    }

    if (url.searchParams.has("player") && (profile || !record.usesSharedPlayer || !url.searchParams.get("player"))) {
      return new Response(request.method === "HEAD" ? null : "Unsupported player selection", { status: 400, headers: importHeaders });
    }
    if (record.usesSharedPlayer && !profile) {
      player = await getSharedArchivePlayer(env.DB, url.searchParams.get("player"));
      if (!url.searchParams.has("player")) {
        // A floating URL without a validator cannot safely resume across a recommendation change.
        if (request.headers.has("Range") && !request.headers.has("If-Range")) {
          return new Response(request.method === "HEAD" ? null : "请使用首次下载重定向后的固定地址续传，或重新开始下载。", {
            status: 409, headers: importHeaders,
          });
        }
        url.searchParams.set("player", player.id);
        url.searchParams.set("zip_builder", downloadZipBuilderVersion);
        return new Response(null, { status: 307, headers: { Location: url.href, "Cache-Control": "no-store" } });
      }
      record = { ...record, playerSha256: player.sha256 };
    }

    const cacheRequest = downloadCacheRequest(request, record, profile);
    cacheKey = downloadBuildCacheKey(cacheRequest);
    const ifRange = request.headers.get("If-Range");
    const currentEtag = downloadEtag(record, profile);
    const rangeHeader = request.method === "GET" && (!ifRange || ifRange === currentEtag)
      ? request.headers.get("Range") : null;
    const bypassDownloadCache = shouldBypassDownloadCache(request, env);
    let sharedCache = null;

    if (request.method === "GET" && !bypassDownloadCache) {
      let cached = await caches.default.match(cacheRequest);
      const cachedSize = cached ? numberHeader(cached.headers.get("Content-Length")) : null;
      if (cached && cachedSize === null) {
        await cached.body?.cancel();
        cached = null;
      }
      if (cached && rangeHeader) {
        await cached.body?.cancel();
        if (cachedSize !== null) {
          const cachedRange = parseDownloadRange(rangeHeader, cachedSize);
          if (!cachedRange) return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${cachedSize}`, "Cache-Control": "no-store" },
          });
          cached = await caches.default.match(new Request(cacheRequest, {
            headers: { Range: `bytes=${cachedRange.start}-${cachedRange.end}` },
          }));
          // Only serve a verified partial response; otherwise use the cold Range path.
          if (cached && (cached.status !== 206 ||
              cached.headers.get("Content-Range") !== `bytes ${cachedRange.start}-${cachedRange.end}/${cachedSize}`)) {
            await cached.body?.cancel();
            cached = null;
          }
        } else cached = null;
      }

      if (cached) {
        record = {
          ...record,
          estimatedR2GetCount: numberHeader(cached.headers.get("X-Estimated-R2-Get-Count")) ?? record.estimatedR2GetCount,
        };
        const range = rangeHeader ? parseDownloadRange(rangeHeader, cachedSize) : null;
        const responseSizeBytes = range ? range.end - range.start + 1 : cachedSize;
        const stream = new FixedLengthStream(responseSizeBytes);
        observeDownloadCompletion(cached.body.pipeTo(stream.writable), env.DB, ctx, request, {
          record, cacheKey, cacheStatus: "HIT", sizeBytes: cachedSize,
          responseSizeBytes, isRange: Boolean(range), metrics, startedAt, stage: "cache-read",
        });
        const response = new Response(stream.readable, { status: cached.status, headers: cached.headers });
        response.headers.set("X-Manifest-SHA256", record.manifestSha256);
        response.headers.set("Content-Disposition", contentDisposition(downloadFileName(record)));
        response.headers.set("X-Download-Cache-Tier", "workers");
        return player || rangeHeader ? withDownloadCacheHeader(response, "HIT", "no-store, no-transform") : response;
      }
    }

    if (!bypassDownloadCache) {
      try {
        sharedCache = await hotDownloadCache(env.DB, cacheKey, record.estimatedR2GetCount);
        const cached = sharedCache && await readDownloadCache(bucket, sharedCache, request.method, rangeHeader, parseDownloadRange, profile === null);
        if (cached?.invalidRange) return new Response(null, {
          status: 416, headers: { "Content-Range": `bytes */${cached.size}`, "Cache-Control": "no-store" },
        });
        if (cached) {
          if (Number.isSafeInteger(cached.estimatedR2GetCount) && cached.estimatedR2GetCount >= 0)
            record = { ...record, estimatedR2GetCount: cached.estimatedR2GetCount };
          const headers = downloadHeaders(record, "HIT", cached.size, profile);
          headers.set("X-Download-Cache-Tier", "r2");
          const responseSizeBytes = cached.range ? cached.range.end - cached.range.start + 1 : cached.size;
          if (cached.range) {
            headers.set("Content-Range", `bytes ${cached.range.start}-${cached.range.end}/${cached.size}`);
            headers.set("Content-Length", String(responseSizeBytes));
            headers.set("Cache-Control", "no-store, no-transform");
          }
          if (request.method === "HEAD") return new Response(null, { headers });
          const stream = new FixedLengthStream(responseSizeBytes);
          observeDownloadCompletion(cached.body.pipeTo(stream.writable), env.DB, ctx, request, {
            record, cacheKey, cacheStatus: "HIT", sizeBytes: cached.size, responseSizeBytes,
            isRange: Boolean(cached.range), metrics, startedAt, stage: "shared-cache-read",
          });
          return new Response(stream.readable, { status: cached.range ? 206 : 200, headers });
        }
      } catch (error) {
        // Cache metadata/storage failures must not prevent an original build.
        console.warn("Shared download cache read failed", error?.message ?? error);
      }
    }

    let layout = await downloadLayout(request, bucket, record, profile, player, ctx, cacheKey + "/" + record.manifestSha256, env.ARCHIVE_BUCKET, rangeHeader);
    const zipSizeBytes = layout.size;
    if (profile || player) record = { ...record, estimatedR2GetCount: layout.estimatedR2GetCount };
    const cacheStatus =
      request.method === "HEAD" || rangeHeader || bypassDownloadCache ? "BYPASS" : "MISS";
    const headers = downloadHeaders(record, cacheStatus, zipSizeBytes, profile);
    const range = rangeHeader ? parseDownloadRange(rangeHeader, zipSizeBytes) : null;
    if (rangeHeader && !range) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${zipSizeBytes}`, "Cache-Control": "no-store" },
      });
    }
    if (range) {
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${zipSizeBytes}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
      headers.set("Cache-Control", "no-store");
    }

    if (request.method === "HEAD") {
      return new Response(null, { headers });
    }

    if (layout.pages) layout = expandZipLayout(layout, range);
    const parts = sharedCache ? Math.floor((range?.end ?? zipSizeBytes - 1) / downloadCacheMaxBytes)
      - Math.floor((range?.start ?? 0) / downloadCacheMaxBytes) + 1 : 0;
    // Allow for segment boundary reopens plus HEAD/GET/PUT and their race guards.
    const storage = prepareZipRead(layout, bucket, player, range, parts * 5, metrics);
    storage.directCoreBytes = env.DOWNLOAD_CORE_BYTES !== "false";
    if (storage.spans) selectDownloadBlocks(storage, sharedCache, zipSizeBytes, range, env.ARCHIVE_BUCKET, metrics);
    if (layout.webSize && !bypassDownloadCache) {
      const webRequest = downloadCacheRequest(request, { ...record, playerSha256: null }, webPlayDownloadProfile);
      storage.webCache = await webPlayCacheSource(bucket, webRequest, layout, range, storage,
        downloadEtag({ ...record, playerSha256: null }, webPlayDownloadProfile), metrics);
    }
    let edgeWriter;
    if (!sharedCache && !range && !bypassDownloadCache && shouldTryWorkersCache(zipSizeBytes)) {
      // Do not tee the ZIP: a faster cache consumer could pull the whole
      // archive after the download stalled or the client disconnected.
      const cacheStream = new FixedLengthStream(zipSizeBytes);
      edgeWriter = cacheStream.writable.getWriter();
      const cached = withDownloadCacheHeader(new Response(cacheStream.readable, { headers }),
        "HIT", "public, max-age=31536000, immutable");
      ctx.waitUntil(caches.default.put(cacheRequest, cached).catch(async error => {
        await edgeWriter.abort(error).catch(() => undefined);
        console.warn("Native download cache put failed", error?.message ?? error);
      }));
    }
    const zipStream = sharedCache
      ? await createCachedDownloadStream(env.ARCHIVE_BUCKET, bucket, sharedCache, zipSizeBytes, range,
          (part) => ({ writeTo: writer => writeZip(writer, layout, storage, part) }),
          record.estimatedR2GetCount, ctx, metrics)
      : createFixedLengthZipStream(layout, storage, range, edgeWriter);
    if (sharedCache) {
      headers.set("X-Download-Cache-Tier", "r2-segments");
      if (zipStream.allCached) headers.set("X-Download-Cache", "HIT");
    }
    const response = new Response(zipStream.readable, {
      status: range ? 206 : 200,
      headers,
    });
    observeDownloadCompletion(zipStream.completion, env.DB, ctx, request, {
      record, cacheKey, cacheStatus, sizeBytes: zipSizeBytes,
      responseSizeBytes: range ? range.end - range.start + 1 : zipSizeBytes,
      isRange: Boolean(range), metrics, startedAt, stage: "zip-stream",
    });

    return response;
  } catch (error) {
    const failureKind = downloadFailureKind(error);
    if (request.method === "GET" && record && cacheKey) {
      ctx.waitUntil(
        recordDownloadFailure(env.DB, {
          record,
          cacheKey,
          failureKind,
          actualR2GetCount: metrics.r2GetCount,
          durationMs: Date.now() - startedAt,
          errorMessage: error?.message ?? "Unknown error",
        }),
      );
    }

    logDownloadFailure(error, request, record, failureKind, "prepare", metrics);

    return request.method === "HEAD"
      ? new Response(null, { status: error?.status ?? 500, headers: importHeaders })
      : jsonResponse(
          {
            ok: false,
            error: "Archive download failed",
            ...(error instanceof HttpError ? { code: error.code } : {}),
            ...(match[2] === "download" ? { detail: error?.message ?? "Unknown error" } : {}),
          },
          { status: error?.status ?? 500, headers: importHeaders },
        );
  }
}

async function getDownloadRecord(db, archiveVersionId, request) {
  if (!Number.isSafeInteger(archiveVersionId) || archiveVersionId <= 0) {
    return null;
  }

  const row = await db
    .prepare(
      `SELECT
        av.id,
        av.manifest_sha256, revision.web_play_revision, revision.previous_manifest_sha256,
        av.packer_version,
        av.total_files,
        av.total_size_bytes,
        av.estimated_r2_get_count,
        av.uses_shared_player,
        w.id AS work_id,
        w.original_title AS work_original_title,
        w.chinese_title AS work_chinese_title,
        w.engine_family,
        w.status AS work_status,w.audience,
        (SELECT ma.blob_sha256 FROM work_media_assets wma
         JOIN media_assets ma ON ma.id = wma.media_asset_id
         WHERE wma.work_id = w.id AND wma.role = 'cover' LIMIT 1) AS cover_blob_sha256
      FROM archive_versions av
      LEFT JOIN archive_web_play_revisions revision ON revision.archive_version_id=av.id AND revision.manifest_sha256=av.manifest_sha256
      JOIN works w ON w.id = av.work_id
      WHERE av.id = ?
        AND av.status = 'published'
        AND av.is_current = 1
        AND w.status = 'published'
      LIMIT 1`,
    )
    .bind(archiveVersionId)
    .first();

  if (!row?.work_original_title) {
    return null;
  }

  const restricted = row.work_status !== "published" || row.audience !== "public";
  if (restricted) {
    const session = await loadRequestSession(db, request);
    const access = workReadCondition(session?.user ?? null);
    if (!await db.prepare(`SELECT 1 FROM works w WHERE w.id=? AND ${access.sql}`)
      .bind(row.work_id, ...access.binds).first()) return null;
  }

  return {
    restricted,
    id: row.id,
    workId: row.work_id,
    coverBlobSha256: row.cover_blob_sha256,
    manifestSha256: row.manifest_sha256,
    webPlayRevision: row.web_play_revision,
    previousManifest: row.previous_manifest_sha256,
    packerVersion: row.packer_version,
    totalSizeBytes: row.total_size_bytes,
    estimatedR2GetCount: row.estimated_r2_get_count,
    usesSharedPlayer: row.uses_shared_player === 1,
    workOriginalTitle: row.work_original_title,
    workChineseTitle: row.work_chinese_title,
    engineFamily: row.engine_family,
  };
}

async function kaiImportMetadata(request, bucket, record) {
  const headers = { "Cache-Control": "no-store" };
  if (!["rpg_maker_2000", "rpg_maker_2003", "rpg_maker_2003_maniac"].includes(record.engineFamily)) {
    return jsonResponse({ error: "This engine is not supported by Kai" }, { status: 422, headers });
  }
  const manifest = await loadManifest(bucket, record.manifestSha256);
  const files = manifest.files.filter((file) => !shouldSkipWebPlayDownloadFile(file.path));
  const zipSizeBytes = prepareZipLayout(buildZipEntries(files)).size;
  const paths = new Set(files.map((file) => file.path.toLowerCase()));
  if (zipSizeBytes > 1024 ** 3 || files.length > 50000 ||
      !paths.has("rpg_rt.ldb") || !paths.has("rpg_rt.lmt")) {
    return jsonResponse({ error: "This archive cannot be imported by Kai" }, { status: 422, headers });
  }
  const downloadUrl = new URL(`/api/archive-versions/${record.id}/download`, request.url);
  downloadUrl.searchParams.set("zip_builder", downloadZipBuilderVersion);
  downloadUrl.searchParams.set("profile", webPlayDownloadProfile);
  if (record.previousManifest || record.webPlayRevision !== record.manifestSha256) downloadUrl.searchParams.set("manifest", record.manifestSha256);
  const body = JSON.stringify({
    schema: "viprpg-kai.import.v1",
    archiveVersionId: record.id,
    workId: record.workId,
    title: record.workChineseTitle || record.workOriginalTitle,
    coverUrl: record.coverBlobSha256
      ? new URL(`/api/media/blobs/${record.coverBlobSha256}`, request.url).href
      : null,
    engineFamily: record.engineFamily,
    manifestSha256: record.manifestSha256,
    downloadUrl: downloadUrl.href,
    zipSizeBytes,
    files: files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
  });
  if (textEncoder.encode(body).byteLength > 8 * 1024 ** 2) {
    return jsonResponse({ error: "Import metadata is too large" }, { status: 422, headers });
  }
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}

function estimateR2GetCount(manifest, files) {
  const blobs = new Set();
  const packIds = new Set();
  for (const { storage } of files) {
    if (storage.kind === "blob") blobs.add(storage.blobSha256);
    else packIds.add(storage.packId);
  }
  const packs = new Set(manifest.corePacks.filter((pack) => packIds.has(pack.id)).map((pack) => pack.sha256));
  return blobs.size + packs.size;
}

function buildZipEntries(files) {
  const blobUses = new Map();
  for (const { storage } of files) {
    if (storage.kind === "blob") {
      blobUses.set(storage.blobSha256, (blobUses.get(storage.blobSha256) ?? 0) + 1);
    }
  }
  return files
    .slice()
    .sort(compareManifestFiles)
    .map((file) => ({
      path: file.path,
      size: file.size,
      crc32: file.crc32,
      mtimeMs: file.mtimeMs,
      storage: file.storage,
      cacheBlob: file.storage.kind === "blob" && blobUses.get(file.storage.blobSha256) > 1,
    }));
}

async function downloadLayout(request, bucket, record, profile, player, ctx, key, cacheBucket, rangeHeader) {
  let cache = zipLayoutCaches.get(cacheBucket);
  if (!cache) zipLayoutCaches.set(cacheBucket, cache = { layouts: new Map(), bytes: 0 });
  let layout = cache.layouts.get(key);
  if (layout) {
    cache.layouts.delete(key);
    cache.layouts.set(key, layout);
  } else {
    const manifest = await loadManifest(bucket, record.manifestSha256);
    const ordinary = profile === null || profile === downloadWithoutPlayerProfile;
    const webFiles = manifest.files.filter(file => !shouldSkipWebPlayDownloadFile(file.path));
    const root = ordinary ? manifest.archiveVersion.gameRoot : null;
    const mainFiles = profile === legacyWebPlayDownloadProfile
      ? manifest.files.filter(file => !shouldSkipWebPlayLocalWrite(file.path))
      : profile === null ? manifest.files : webFiles;
    const files = root ? mainFiles.map(file => ({
      ...file, path: root + "/" + file.path, pathSortKey: root.toLowerCase() + "/" + file.pathSortKey,
    })) : [...mainFiles];
    const playerPath = (root ? root + "/" : "") + "Player.exe";
    if (ordinary) {
      for (const extra of manifest.extras ?? []) {
        if (profile !== downloadWithoutPlayerProfile || extra.path.toLowerCase() !== playerPath.toLowerCase()) files.push(extra);
      }
    }
    const entries = buildZipEntries(files);
    if (player) {
      if (files.some(file => file.path.toLowerCase() === playerPath.toLowerCase())) throw new Error("Shared player path conflicts with archive files");
      entries.push({ path: playerPath, size: player.size_bytes,
        crc32: await sharedPlayerCrc32(request, bucket, player, ctx), mtimeMs: Date.UTC(1980, 0, 1),
        storage: { kind: "shared_player" } });
      entries.sort(compareManifestFiles);
    }
    layout = { ...prepareZipLayout(entries), webSize: 0,
      usesSharedPlayer: Boolean(manifest.archiveVersion.sharedPlayer),
      corePacks: new Map(manifest.corePacks.map(({ id, sha256 }) => [id, { sha256 }])),
      estimatedR2GetCount: estimateR2GetCount(manifest, files) + (player ? 1 : 0) };
    if (ordinary) {
      // The donor needs only STORE offsets. Reuse the verified local entries
      // and their UTF-8 lengths instead of building a second complete ZIP.
      const prefix = root ? root + "/" : "";
      const prefixBytes = textEncoder.encode(prefix).length;
      const byPath = new Map(layout.entries.map(entry => [entry.path, entry]));
      let offset = 0, directorySize = 0;
      for (const file of webFiles.sort(compareManifestFiles)) {
        if (root) validateZipPath(file.path);
        const entry = byPath.get(prefix + file.path);
        const nameBytes = entry.pathBytes.length - prefixBytes;
        entry.webOffset = offset + 30 + nameBytes;
        offset = entry.webOffset + entry.size;
        directorySize += 46 + nameBytes;
      }
      layout.webSize = offset + directorySize + 22;
    }
    layout.blocks = ordinary || profile === webPlayDownloadProfile
      ? planDownloadBlocks(layout.entries, record.manifestSha256, ordinary, manifest.archiveVersion.gameRoot)
      : [];
    // Conservative metadata budget, including object overhead and retained strings.
    layout.weight = layout.entries.reduce((sum, entry) => sum + 512 + entry.pathBytes.length +
      (entry.block ? 48 + (entry.blockPath === entry.pathBytes ? 0 : entry.blockPath.length + 64) : 0) +
      2 * (entry.path.length + (entry.storage.entry?.length ?? 0) + (entry.storage.packId?.length ?? 0)),
    512 + layout.corePacks.size * 256);
    // Large archives exceed the object budget even for a tiny resume. Keep
    // compact pages only when Range traffic can reuse them, with the same cap.
    const saved = layout.weight <= zipLayoutCacheMaxBytes ? layout :
      rangeHeader && packZipLayout(layout, ordinary ? null : manifest.archiveVersion.gameRoot);
    if (saved) {
      // Another request may have populated this key while we read its manifest.
      cache.bytes -= cache.layouts.get(key)?.weight ?? 0;
      cache.layouts.delete(key);
      cache.layouts.set(key, saved);
      cache.bytes += saved.weight;
      while (cache.layouts.size > 16 || cache.bytes > zipLayoutCacheMaxBytes) {
        const oldest = cache.layouts.keys().next().value;
        cache.bytes -= cache.layouts.get(oldest).weight;
        cache.layouts.delete(oldest);
      }
    }
  }
  if (layout.usesSharedPlayer !== record.usesSharedPlayer) {
    throw new Error("Shared player policy does not match archive record");
  }
  return layout;
}

// Internal, isolate-local metadata only. Do not retain entry objects, file
// streams or the original manifest. The published ZIP and end record are unchanged.
function packZipLayout(layout, webRoot) {
  const pages = [];
  const blockIds = new Map(layout.blocks.map((block, i) => [block, i]));
  let weight = 512 + layout.corePacks.size * 256 + layout.blocks.length * 512;
  for (let i = 0; i < layout.entries.length; i += 128) {
    const page = layout.entries.slice(i, i + 128);
    const first = page[0], last = page.at(-1);
    const bytes = textEncoder.encode(JSON.stringify(page.map(e => [
      e.path, e.size, e.crc32, e.storage, e.cacheBlob, e.dosDate, e.dosTime,
      e.localHeaderOffset, e.centralHeaderOffset, e.webOffset, blockIds.get(e.block), e.blockOffset,
    ])));
    weight += bytes.byteLength + 256;
    if (weight > zipLayoutCacheMaxBytes) return null;
    pages.push({ start: first.localHeaderOffset, end: last.dataStart + last.size,
      central: first.centralHeaderOffset, centralEnd: last.centralHeaderOffset + 46 + last.pathBytes.length, bytes });
  }
  return { ...layout, entries: undefined, pages, webRoot, weight };
}

function expandZipLayout(layout, range) {
  const entries = [];
  for (const page of layout.pages) {
    // A range at the end of local data can also contain the first directory
    // records. Keep both sets in the original file order and absolute offsets.
    if (range && (range.end < page.start || range.start >= page.end) &&
        (range.end < page.central || range.start >= page.centralEnd)) continue;
    for (const [path, size, crc32, storage, cacheBlob, dosDate, dosTime,
      localHeaderOffset, centralHeaderOffset, webOffset, blockId, blockOffset] of JSON.parse(textDecoder.decode(page.bytes))) {
      const pathBytes = textEncoder.encode(path);
      const entry = { path, size, crc32, storage, cacheBlob, dosDate, dosTime, localHeaderOffset, centralHeaderOffset,
        pathBytes, dataStart: localHeaderOffset + 30 + pathBytes.length, webOffset: webOffset ?? undefined };
      if (blockId !== null) {
        entry.block = layout.blocks[blockId];
        entry.blockPath = layout.webRoot ? textEncoder.encode(layout.webRoot + "/" + path) : pathBytes;
        entry.blockOffset = blockOffset;
      }
      entries.push(entry);
    }
  }
  return { ...layout, entries };
}

async function openManifestFile(file, context, range) {
  const { bucket, corePacks, corePackCache, corePackEntries, blobReadCache } = context;
  const storage = file.storage;

  if (storage.kind === "blob") {
    return blobReadCache.open(storage.blobSha256, file.size, range, file.cacheBlob);
  }

  const corePack = corePacks.get(storage.packId);

  if (!corePack) {
    throw new Error(`Missing core pack declaration: ${storage.packId}`);
  }

  let entriesPromise = corePackCache.get(corePack.sha256);

  if (!entriesPromise) {
    entriesPromise = loadCorePackEntries(bucket, corePack.sha256, corePackEntries.get(corePack.sha256));
    corePackCache.set(corePack.sha256, entriesPromise);
  }

  const entries = await entriesPromise;
  const bytes = entries.get(storage.entry);

  if (!bytes) {
    throw new Error(`Missing core pack entry: ${storage.entry}`);
  }
  if (bytes.byteLength !== file.size) throw new Error(`Core pack entry size mismatch: ${file.path}`);
  const part = range ? bytes.subarray(range.offset, range.offset + range.length) : bytes;
  return context.directCoreBytes ? part : streamBytes(part);
}

class BlobReadCache {
  constructor(bucket) {
    this.bucket = bucket;
    this.promises = new Map();
    this.reservedBytes = 0;
  }

  async open(sha256, size, range, reused) {
    // Reuse admitted bytes even when no budget remains for another entry.
    const cached = !range && this.promises.get(sha256);
    if (cached) return cached;
    if (range || !reused || !this.shouldCache(size)) {
      const object = await this.bucket.get(blobKey(sha256), range ? { range } : undefined);

      if (!object?.body) {
        throw new Error(`Missing blob object: ${sha256}`);
      }
      if (object.size !== size) {
        await object.body.cancel().catch(() => undefined);
        throw new Error(`Blob size mismatch for ${sha256}: expected ${size}, got ${object.size}`);
      }

      if ((range?.length ?? size) <= smallBlobBytes) return new Uint8Array(await object.arrayBuffer());
      return object.body;
    }

    this.reservedBytes += size;
    const promise = this.loadBytes(sha256, size).catch((error) => {
      this.reservedBytes -= size;
      this.promises.delete(sha256);
      throw error;
    });
    promise.catch(() => undefined);
    this.promises.set(sha256, promise);

    return promise;
  }

  shouldCache(size) {
    return (
      Number.isSafeInteger(size) &&
      size >= 0 &&
      size <= blobReadCacheMaxEntryBytes &&
      this.reservedBytes + size <= blobReadCacheMaxTotalBytes
    );
  }

  async loadBytes(sha256, expectedSize) {
    const object = await this.bucket.get(blobKey(sha256));

    if (!object) {
      throw new Error(`Missing blob object: ${sha256}`);
    }

    const bytes = new Uint8Array(await object.arrayBuffer());

    if (bytes.byteLength !== expectedSize) {
      throw new Error(
        `Blob size mismatch for ${sha256}: expected ${expectedSize}, got ${bytes.byteLength}`,
      );
    }

    return bytes;
  }
}

async function loadCorePackEntries(bucket, sha256, names) {
  const object = await bucket.get(corePackKey(sha256));

  if (!object) {
    throw new Error(`Missing core pack object: ${sha256}`);
  }

  // A compressed entry still needs inflation, but unrelated entries do not.
  const unzipped = unzipSync(new Uint8Array(await object.arrayBuffer()), {
    filter: (entry) => names.has(entry.name),
  });
  const entries = new Map();

  for (const [path, bytes] of Object.entries(unzipped)) {
    entries.set(path, bytes);
  }

  return entries;
}

function parseDownloadRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      (!match[1] && Number(match[2]) <= 0) || start < 0 || start >= size || end < start) return null;
  return { start, end };
}

// Find the first segment whose exclusive end lies after the requested byte.
function firstOverlappingEntry(entries, offset, endOf) {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (endOf(entries[middle]) <= offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

function prepareZipRead(layout, bucket, player, range, cacheOperations, metrics) {
  const { entries } = layout;
  const firstLocal = range ? firstOverlappingEntry(entries, range.start, (entry) => entry.dataStart + entry.size) : 0;
  let lastLocal = firstLocal;
  metrics.generatedZipBytes = 0;
  const storage = { bucket, player, metrics, corePacks: layout.corePacks,
    corePackCache: new Map(), corePackEntries: new Map(), blobReadCache: new BlobReadCache(bucket) };
  if (cacheOperations && layout.blocks.length && (!range || range.end - range.start + 1 >= 256 * 1024))
    storage.spans = new Map();
  let sourceReadUpperBound = 0;
  while (lastLocal < entries.length && (!range || entries[lastLocal].localHeaderOffset <= range.end)) {
    const entry = entries[lastLocal++];
    if (storage.spans && entry.block) {
      let span = storage.spans.get(entry.block);
      if (!span) storage.spans.set(entry.block, span = { start: entry.blockOffset, count: 0 });
      span.end = entry.blockOffset + 30 + entry.blockPath.length + entry.size;
      span.count++;
    }
    if (range && (entry.size === 0 || entry.dataStart > range.end || entry.dataStart + entry.size <= range.start)) continue;
    // Count each blob/player opening. Repeated blobs may exceed the byte cache
    // budget; partially covered files cannot reuse it. Core packs are fetched once each.
    if (entry.storage.kind !== "core_pack") {
      sourceReadUpperBound += 1;
      continue;
    }
    const pack = storage.corePacks.get(entry.storage.packId);
    if (!pack) throw new Error(`Missing core pack declaration: ${entry.storage.packId}`);
    let names = storage.corePackEntries.get(pack.sha256);
    if (!names) storage.corePackEntries.set(pack.sha256, names = new Set());
    names.add(entry.storage.entry);
  }
  sourceReadUpperBound += storage.corePackEntries.size;
  if (sourceReadUpperBound + downloadSubrequestReserve + cacheOperations > downloadSubrequestLimit) {
    throw new HttpError(503, "此归档需要分段下载，当前下载范围过大。请缩小下载范围后重试。", "download_requires_range");
  }
  storage.firstLocal = firstLocal;
  storage.lastLocal = lastLocal;
  storage.cacheBudget = downloadSubrequestLimit - downloadSubrequestReserve - cacheOperations - sourceReadUpperBound;
  return storage;
}

function createFixedLengthZipStream(layout, storage, range, edgeWriter) {
  // The entire request's source budget was checked before opening a body.
  const { readable, writable } = new FixedLengthStream(range ? range.end - range.start + 1 : layout.size);
  const writer = writable.getWriter();
  const writing = edgeWriter
    ? pumpSegment(writer, edgeWriter, layout.size, () => ({ writeTo: sink => writeZip(sink, layout, storage, range) }))
    : writeZip(writer, layout, storage, range);
  const completion = writing
    .then(() => writer.close())
    .catch(async (error) => {
      await writer.abort(error).catch(() => undefined);
      throw error;
    })
    .finally(() => writer.releaseLock());

  return { readable, completion };
}

async function writeZip(writer, layout, storage, range) {
  // A disconnected reader may never request the next 64 KiB flush. Watch
  // the public writer once, across every segment of this download.
  if (!storage.watchingOutput) {
    storage.watchingOutput = true;
    writer.closed.catch(() => { storage.disconnected = true; });
  }
  const firstLocal = range ? firstOverlappingEntry(layout.entries, range.start, (entry) => entry.dataStart + entry.size) : 0;
  const lastLocal = range ? firstOverlappingEntry(layout.entries, range.end, (entry) => entry.localHeaderOffset) : layout.entries.length;
  const { entries } = layout;
  const blocks = storage.blocks;
  const openPromises = new Map();
  let nextToPrefetch = firstLocal;
  let buffer = new Uint8Array(zipWriteBufferBytes);
  let buffered = 0;

  function flush() {
    if (!buffered) return;
    const chunk = buffer.subarray(0, buffered);
    buffer = new Uint8Array(zipWriteBufferBytes);
    buffered = 0;
    return writer.write(chunk);
  }

  // Appending small headers/chunks is synchronous. Only actual output yields.
  function emit(bytes) {
    if (bytes.byteLength >= zipWriteBufferBytes) {
      const pending = flush();
      storage.metrics.generatedZipBytes += bytes.byteLength;
      return pending ? pending.then(() => writer.write(bytes)) : writer.write(bytes);
    }
    if (buffered + bytes.byteLength > buffer.byteLength) return flush().then(() => emit(bytes));
    buffer.set(bytes, buffered);
    storage.metrics.generatedZipBytes += bytes.byteLength;
    buffered += bytes.byteLength;
    if (buffered === buffer.byteLength) return flush();
  }

  function write(bytes, offset) {
    const start = range ? Math.max(0, range.start - offset) : 0;
    const end = range ? Math.min(bytes.byteLength, range.end + 1 - offset) : bytes.byteLength;
    if (start < end) return emit(start === 0 && end === bytes.byteLength ? bytes : bytes.subarray(start, end));
  }

  // A 16 MiB segment boundary can split a file. Only a gap-free sequence
  // from the first payload through the last is eligible for a cache PUT.
  function capture(entry, header, bytes, offset) {
    const active = blocks?.active;
    if (!active?.capture || active.plan !== entry.block) return;
    const at = entry.blockOffset + 30 + entry.blockPath.length + offset - entry.dataStart;
    if (active.filled === entry.blockOffset && offset === entry.dataStart) {
      const local = header && entry.blockPath === entry.pathBytes ? header :
        localFileHeader(entry.blockPath, entry.crc32, entry.size, entry.dosTime, entry.dosDate);
      active.capture.set(local, active.filled);
      active.filled += local.length;
    }
    if (at !== active.filled) {
      active.capture = null;
      return;
    }
    active.capture.set(bytes, at);
    active.filled += bytes.length;
    if (active.filled === active.plan.size) return commitDownloadBlock(blocks.bucket, active);
  }

  function prefetchThrough(exclusiveIndex) {
    while (nextToPrefetch < lastLocal && nextToPrefetch < exclusiveIndex) {
      const entry = entries[nextToPrefetch];
      // Do not speculatively open hundreds of source objects behind a hit.
      if (blocks && entry.block) {
        if (entry.block !== blocks.active?.plan) break;
        if (blocks.active.bytes) { nextToPrefetch++; continue; }
      }
      const dataStart = entry.dataStart;
      const dataEnd = dataStart + entry.size;
      if (!range || (entry.size > 0 && dataStart <= range.end && dataEnd > range.start)) {
        const fileRange = range && (range.start > dataStart || range.end + 1 < dataEnd) ? {
          offset: Math.max(0, range.start - dataStart),
          length: Math.min(dataEnd, range.end + 1) - Math.max(dataStart, range.start),
        } : null;
        const promise = openZipEntry(entry, storage, fileRange);
        promise.catch(() => undefined);
        openPromises.set(nextToPrefetch, { promise, range: fileRange });
      }
      nextToPrefetch += 1;
    }
  }

  try {
    for (let index = firstLocal; index < lastLocal; index += 1) {
      if (storage.disconnected) throw new DOMException("Download interrupted", "AbortError");
      const entry = entries[index];
      const { pathBytes, dosTime, dosDate, localHeaderOffset } = entry;
      let header;
      // Send the first header before waiting for either the block or its
      // source blobs. The cached run below then starts at the file body.
      if (blocks && entry.block && index === firstLocal && (!range || entry.dataStart > range.start)) {
        header = localFileHeader(pathBytes, entry.crc32, entry.size, dosTime, dosDate);
        const pending = write(header, localHeaderOffset);
        if (pending) await pending;
        await flush();
      }
      if (blocks && entry.block) {
        if (blocks.active?.plan !== entry.block) blocks.active = await openDownloadBlock(storage, entry.block);
        const bytes = blocks.active.bytes;
        if (bytes) {
          let from = entry.blockOffset - blocks.active.start;
          let offset = localHeaderOffset;
          if (entry.blockPath !== pathBytes) {
            // A different root changes the header only; the body is identical.
            if (!header) {
              const pending = write(localFileHeader(pathBytes, entry.crc32, entry.size, dosTime, dosDate), offset);
              if (pending) await pending;
            }
            from += 30 + entry.blockPath.length;
            offset = entry.dataStart;
          } else {
            // Adjacent STORE records have no descriptors or absolute offsets.
            // Transfer the entire run, clipped to the requested ZIP range.
            while (index + 1 < lastLocal && entries[index + 1].block === entry.block) index++;
          }
          const end = entries[index].dataStart + entries[index].size;
          const lo = Math.max(header ? entry.dataStart : offset, range?.start ?? 0);
          const hi = Math.min(end, (range?.end ?? end) + 1);
          if (hi > lo) {
            // Bound progress between cancellation/backpressure checks even
            // when thousands of adjacent records collapse into one run.
            for (let at = lo; at < hi; at += 256 * 1024) {
              const stop = Math.min(hi, at + 256 * 1024);
              const pending = emit(bytes.subarray(from + at - offset, from + stop - offset));
              if (pending) await pending;
              blocks.metrics.cachedBytes += stop - at;
            }
          }
          nextToPrefetch = Math.max(index + 1, nextToPrefetch);
          continue;
        }
      }
      prefetchThrough(index + zipEntryOpenPrefetch);

      if (!header && (!range || entry.dataStart > range.start)) {
        header = localFileHeader(pathBytes, entry.crc32, entry.size, dosTime, dosDate);
        const pending = write(header, localHeaderOffset);
        if (pending) await pending;
      }
      // Deliver the first available ZIP bytes before awaiting the first object.
      if (index === firstLocal) {
        const pending = flush();
        if (pending) await pending;
      }

      if (openPromises.has(index)) {
        const pending = openPromises.get(index);
        const expectedSize = pending.range?.length ?? entry.size;
        let actualSize = 0;
        let offset = entry.dataStart + (pending.range?.offset ?? 0);
        const source = await pending.promise;
        openPromises.delete(index);
        if (source instanceof Uint8Array) {
          if (source.byteLength !== expectedSize) throw new Error(`ZIP entry size mismatch for ${entry.path}: expected ${expectedSize}, got ${source.byteLength}`);
          const saving = capture(entry, header, source, offset);
          if (saving) await saving;
          const writing = write(source, offset);
          if (writing) await writing;
          continue;
        }
        const reader = source.getReader();

        try {
          while (true) {
            const result = await reader.read();

            if (result.done) {
              break;
            }

            const chunk = normalizeChunk(result.value);
            actualSize += chunk.byteLength;
            if (actualSize > expectedSize) throw new Error(`ZIP entry exceeded requested length: ${entry.path}`);
            const saving = capture(entry, header, chunk, offset);
            if (saving) await saving;
            const writing = write(chunk, offset);
            if (writing) await writing;
            offset += chunk.byteLength;
          }
        } catch (error) {
          await reader.cancel(error).catch(() => undefined);
          throw error;
        } finally {
          reader.releaseLock();
        }

        if (actualSize !== expectedSize) {
          throw new Error(
            `ZIP entry size mismatch for ${entry.path}: expected ${expectedSize}, got ${actualSize}`,
          );
        }
      }
    }
  } finally {
    // A failed read, write or canceled consumer must not leave prefetched
    // responses occupying connections. Pending opens are canceled on arrival.
    storage.metrics.pendingOpens = openPromises.size;
    await Promise.allSettled(
      [...openPromises.values()].map(async ({ promise }) => {
        const source = await promise;
        if (!(source instanceof Uint8Array)) await source.cancel();
      }),
    );
  }

  const firstCentral = range ? firstOverlappingEntry(entries, range.start,
    (entry) => entry.centralHeaderOffset + 46 + entry.pathBytes.length) : 0;
  for (let index = firstCentral; index < entries.length; index++) {
    const entry = entries[index];
    if (range && entry.centralHeaderOffset > range.end) break;
    const pending = write(centralDirectoryHeader(entry), entry.centralHeaderOffset);
    if (pending) await pending;
  }
  const ending = write(layout.endRecord, layout.size - layout.endRecord.length);
  if (ending) await ending;
  const flushing = flush();
  if (flushing) await flushing;
}

async function openZipEntry(entry, storage, range) {
  if (entry.storage.kind !== "shared_player") {
    if (storage.webCache && entry.webOffset !== undefined && entry.size) {
      return storage.webCache.open(entry.webOffset, entry.size, range, part => openManifestFile(entry, storage, part));
    }
    return openManifestFile(entry, storage, range);
  }
  const object = await storage.bucket.get(storage.player.object_key, range ? { range } : undefined);
  assertSharedPlayerObject(storage.player, object);
  return object.body;
}

function prepareZipLayout(entries) {
  let offset = 0;
  let centralDirectorySize = 0;
  const planned = [];

  for (const entry of entries) {
    validateZipPath(entry.path);

    const pathBytes = textEncoder.encode(entry.path);

    assertZip16Value(pathBytes.byteLength, "ZIP path length");
    assertZip32Value(entry.size, "ZIP entry size");
    assertZip32Value(entry.crc32, "ZIP entry CRC32");
    assertZip32Value(offset, "ZIP local header offset");

    planned.push({ ...entry, pathBytes, ...toDosDateTime(entry.mtimeMs),
      localHeaderOffset: offset, dataStart: offset + 30 + pathBytes.byteLength });
    offset += 30 + pathBytes.byteLength;
    offset += entry.size;
    centralDirectorySize += 46 + pathBytes.byteLength;

    assertSafeZipSize(offset, "ZIP local data size");
    assertSafeZipSize(centralDirectorySize, "ZIP central directory size");
  }

  assertZip16Value(entries.length, "ZIP entry count");
  assertZip32Value(offset, "ZIP central directory offset");
  assertZip32Value(centralDirectorySize, "ZIP central directory size");

  const totalSize = offset + centralDirectorySize + 22;

  assertSafeZipSize(totalSize, "ZIP total size");

  let centralHeaderOffset = offset;
  for (const entry of planned) {
    entry.centralHeaderOffset = centralHeaderOffset;
    centralHeaderOffset += 46 + entry.pathBytes.length;
  }
  return { entries: planned, size: totalSize,
    endRecord: endOfCentralDirectory(entries.length, centralDirectorySize, offset) };
}

function localFileHeader(pathBytes, crc32, size, dosTime, dosDate) {
  assertZip16Value(pathBytes.byteLength, "ZIP path length");
  assertZip32Value(crc32, "ZIP entry CRC32");
  assertZip32Value(size, "ZIP entry size");

  const bytes = new Uint8Array(30 + pathBytes.byteLength);
  const view = new DataView(bytes.buffer);

  view.setUint32(0, localFileHeaderSignature, true);
  view.setUint16(4, zipVersion20, true);
  view.setUint16(6, zipFlagUtf8, true);
  view.setUint16(8, zipMethodStore, true);
  view.setUint16(10, dosTime, true);
  view.setUint16(12, dosDate, true);
  view.setUint32(14, crc32, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, pathBytes.byteLength, true);
  view.setUint16(28, 0, true);
  bytes.set(pathBytes, 30);

  return bytes;
}

function centralDirectoryHeader(entry) {
  assertZip16Value(entry.pathBytes.byteLength, "ZIP path length");

  const bytes = new Uint8Array(46 + entry.pathBytes.byteLength);
  const view = new DataView(bytes.buffer);

  view.setUint32(0, centralDirectorySignature, true);
  view.setUint16(4, zipVersion20, true);
  view.setUint16(6, zipVersion20, true);
  view.setUint16(8, zipFlagUtf8, true);
  view.setUint16(10, zipMethodStore, true);
  view.setUint16(12, entry.dosTime, true);
  view.setUint16(14, entry.dosDate, true);
  view.setUint32(16, entry.crc32, true);
  view.setUint32(20, entry.size, true);
  view.setUint32(24, entry.size, true);
  view.setUint16(28, entry.pathBytes.byteLength, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, entry.localHeaderOffset, true);
  bytes.set(entry.pathBytes, 46);

  return bytes;
}

function endOfCentralDirectory(entryCount, centralDirectorySize, centralDirectoryOffset) {
  const bytes = new Uint8Array(22);
  const view = new DataView(bytes.buffer);

  view.setUint32(0, endOfCentralDirectorySignature, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralDirectorySize, true);
  view.setUint32(16, centralDirectoryOffset, true);
  view.setUint16(20, 0, true);

  return bytes;
}

function validateZipPath(path) {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`Invalid ZIP path: ${path}`);
  }
}

function normalizeChunk(value) {
  if (value.byteOffset === 0 && value.byteLength === value.buffer.byteLength) {
    return value;
  }

  return new Uint8Array(value);
}

function streamBytes(bytes) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function downloadEtag(record, profile) {
  return `"archive-${record.id}-${profile === webPlayDownloadProfile ? record.webPlayRevision : record.manifestSha256}-${downloadZipBuilderVersion}${profile ? `-${profile}` : ""}${record.playerSha256 ? `-${record.playerSha256}` : ""}"`;
}

function downloadHeaders(record, cacheStatus, contentLength, profile) {
  const headers = new Headers();

  headers.set("Content-Type", "application/zip");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(contentLength));
  headers.set("Content-Disposition", contentDisposition(downloadFileName(record)));
  headers.set("Cache-Control", record.restricted ? "private, no-store, no-transform" : record.playerSha256 ? "no-store, no-transform" : "public, max-age=31536000, immutable");
  if (record.playerSha256) headers.set("X-Player-SHA256", record.playerSha256);
  headers.set("ETag", downloadEtag(record, profile));
  headers.set("X-Archive-Version-Id", String(record.id));
  headers.set("X-Manifest-SHA256", record.manifestSha256);
  headers.set("X-Estimated-R2-Get-Count", String(record.estimatedR2GetCount));
  headers.set("X-Download-Cache", cacheStatus);
  headers.set("X-Download-Zip-Builder", downloadZipBuilderVersion);

  return headers;
}

function downloadFileName(record) {
  return `${record.workChineseTitle || record.workOriginalTitle}.zip`;
}

function contentDisposition(fileName) {
  const fallback =
    fileName
      .normalize("NFKD")
      .replace(/[^\x20-\x7e]+/g, "_")
      .replace(/[\\"]/g, "_")
      .trim() || "archive.zip";

  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeRFC5987(fileName)}`;
}

function encodeRFC5987(value) {
  return encodeURIComponent(value).replace(/['()]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function downloadCacheRequest(request, record, profile) {
  const url = new URL(request.url);

  url.search = "";
  url.pathname = `/api/archive-versions/${record.id}/download/cache/${profile === webPlayDownloadProfile ? record.webPlayRevision : record.manifestSha256}/${record.packerVersion}/${downloadZipBuilderVersion}`;
  if (profile) url.pathname += `/${profile}`;
  if (record.playerSha256) url.pathname += `/player/${record.playerSha256}`;

  return new Request(url.toString(), { method: "GET" });
}

function downloadBuildCacheKey(request) {
  const url = new URL(request.url);

  return `${url.pathname}${url.search}`;
}

function numberHeader(value) {
  if (!value || !/^\d+$/.test(value)) {
    return null;
  }

  const number = Number(value);

  return Number.isSafeInteger(number) ? number : null;
}

function shouldTryWorkersCache(totalSizeBytes) {
  return totalSizeBytes > 0 && totalSizeBytes <= 500 * 1024 * 1024;
}

function shouldBypassDownloadCache(request, env) {
  const url = new URL(request.url);

  return (
    url.searchParams.get("debug_download_cache") === "bypass" &&
    env.APP_ORIGIN === "https://staging.viprpg.org"
  );
}

async function recordDownloadAccess(db, input) {
  const hitIncrement = input.cacheStatus === "HIT" ? 1 : 0;
  const missIncrement = input.cacheStatus === "MISS" ? 1 : 0;
  const bypassIncrement = input.cacheStatus === "BYPASS" ? 1 : 0;

  await db
    .prepare(
      `INSERT INTO download_builds (
        archive_version_id,
        manifest_sha256,
        cache_key,
        status,
        size_bytes,
        estimated_r2_get_count,
        actual_r2_get_count,
        download_count,
        cache_hit_count,
        cache_miss_count,
        cache_bypass_count,
        total_r2_get_count,
        full_download_count,
        range_download_count,
        full_cache_hit_count,
        total_bytes_served,
        cached_bytes_served,
        observed_r2_get_count,
        last_cache_status,
        last_duration_ms,
        last_success_at,
        created_at,
        last_accessed_at
      ) VALUES (?, ?, ?, 'ready', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(cache_key) DO UPDATE SET
        status = 'ready',
        size_bytes = excluded.size_bytes,
        estimated_r2_get_count = excluded.estimated_r2_get_count,
        actual_r2_get_count = COALESCE(download_builds.actual_r2_get_count, 0) + excluded.actual_r2_get_count,
        download_count = download_builds.download_count + 1,
        cache_hit_count = download_builds.cache_hit_count + excluded.cache_hit_count,
        cache_miss_count = download_builds.cache_miss_count + excluded.cache_miss_count,
        cache_bypass_count = download_builds.cache_bypass_count + excluded.cache_bypass_count,
        total_r2_get_count = download_builds.total_r2_get_count + excluded.total_r2_get_count,
        full_download_count = download_builds.full_download_count + excluded.full_download_count,
        range_download_count = download_builds.range_download_count + excluded.range_download_count,
        full_cache_hit_count = download_builds.full_cache_hit_count + excluded.full_cache_hit_count,
        total_bytes_served = download_builds.total_bytes_served + excluded.total_bytes_served,
        cached_bytes_served = download_builds.cached_bytes_served + excluded.cached_bytes_served,
        observed_r2_get_count = download_builds.observed_r2_get_count + excluded.observed_r2_get_count,
        last_cache_status = excluded.last_cache_status,
        last_duration_ms = excluded.last_duration_ms,
        last_success_at = CURRENT_TIMESTAMP,
        last_accessed_at = CURRENT_TIMESTAMP`,
    )
    .bind(
      input.record.id,
      input.record.manifestSha256,
      input.cacheKey,
      input.sizeBytes,
      input.record.estimatedR2GetCount,
      input.actualR2GetCount,
      hitIncrement,
      missIncrement,
      bypassIncrement,
      input.actualR2GetCount,
      input.isRange ? 0 : 1,
      input.isRange ? 1 : 0,
      !input.isRange ? hitIncrement : 0,
      input.responseSizeBytes,
      hitIncrement ? input.responseSizeBytes : input.cachedBytes,
      input.actualR2GetCount,
      input.cacheStatus,
      input.durationMs,
    )
    .run()
    .catch((error) => {
      console.warn("Download observability write failed", error?.message ?? error);
    });
}

async function recordDownloadFailure(db, input) {
  await db
    .prepare(
      `INSERT INTO download_builds (
        archive_version_id,
        manifest_sha256,
        cache_key,
        status,
        estimated_r2_get_count,
        download_count,
        failure_count,
        interrupted_count,
        server_failure_count,
        observed_r2_get_count,
        last_duration_ms,
        last_error_message,
        last_failure_kind,
        last_failure_at,
        last_failure_message,
        last_failure_duration_ms,
        created_at,
        last_accessed_at
      ) VALUES (?, ?, ?, 'failed', ?, 0, 1, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(cache_key) DO UPDATE SET
        status = 'failed',
        estimated_r2_get_count = excluded.estimated_r2_get_count,
        failure_count = download_builds.failure_count + 1,
        interrupted_count = download_builds.interrupted_count + excluded.interrupted_count,
        server_failure_count = download_builds.server_failure_count + excluded.server_failure_count,
        observed_r2_get_count = download_builds.observed_r2_get_count + excluded.observed_r2_get_count,
        last_duration_ms = excluded.last_duration_ms,
        last_error_message = excluded.last_error_message,
        last_failure_kind = excluded.last_failure_kind,
        last_failure_at = CURRENT_TIMESTAMP,
        last_failure_message = excluded.last_failure_message,
        last_failure_duration_ms = excluded.last_failure_duration_ms,
        last_accessed_at = CURRENT_TIMESTAMP`,
    )
    .bind(
      input.record.id,
      input.record.manifestSha256,
      input.cacheKey,
      input.record.estimatedR2GetCount,
      input.failureKind === "interrupted" ? 1 : 0,
      input.failureKind === "server" ? 1 : 0,
      input.actualR2GetCount,
      Math.max(0, input.durationMs),
      String(input.errorMessage ?? "Unknown error").slice(0, 1000),
      input.failureKind,
      String(input.errorMessage ?? "Unknown error").slice(0, 1000),
      Math.max(0, input.durationMs),
    )
    .run()
    .catch((error) => {
      console.warn("Download failure observability write failed", error?.message ?? error);
    });
}

function downloadFailureKind(error) {
  // A transport interruption can come from either side. Do not claim that
  // "Network connection lost" proves a user deliberately canceled a download.
  return error?.name === "AbortError" ||
    /^Network connection lost\.?$/i.test(String(error?.message ?? ""))
    ? "interrupted" : "server";
}

function logDownloadFailure(error, request, record, failureKind, stage, metrics) {
  const log = failureKind === "interrupted" ? console.warn : console.error;
  log.call(console, `Native archive download ${failureKind === "interrupted" ? "interrupted" : "failed"}`, {
    archiveVersionId: record?.id ?? null, stage, failureKind, ...metrics,
    range: request.headers.get("Range")?.slice(0, 160) ?? null,
    errorMessage: String(error?.message ?? "Unknown error").slice(0, 1000),
  });
}

function observeDownloadCompletion(completion, db, ctx, request, input) {
  ctx.waitUntil(completion.then(
    () => recordDownloadAccess(db, {
      ...input, actualR2GetCount: input.metrics.r2GetCount,
      cachedBytes: input.metrics.cachedBytes,
      cacheStatus: input.metrics.cachedBytes === input.responseSizeBytes ? "HIT" : input.cacheStatus,
      durationMs: Date.now() - input.startedAt,
    }),
    (error) => {
      const failureKind = downloadFailureKind(error);
      logDownloadFailure(error, request, input.record, failureKind, input.stage);
      return recordDownloadFailure(db, {
        record: input.record, cacheKey: input.cacheKey, failureKind,
        actualR2GetCount: input.metrics.r2GetCount,
        durationMs: Date.now() - input.startedAt, errorMessage: error?.message ?? "Unknown error",
      });
    },
  ));
}

function withDownloadCacheHeader(response, cacheStatus, cacheControl) {
  const headers = new Headers(response.headers);

  headers.set("X-Download-Cache", cacheStatus);
  if (cacheControl) headers.set("Cache-Control", cacheControl);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function sharedPlayerCrc32(request, bucket, player, ctx) {
  if (Number.isInteger(player.crc32) && player.crc32 >= 0 && player.crc32 <= uint32Max) return player.crc32;
  // Older published artifacts have no CRC32. Read once per edge cache lifetime;
  // this never mutates their database identity or requires a replacement upload.
  const key = new Request(new URL(`/internal/archive-player-crc32/${player.sha256}`, request.url));
  const cached = await caches.default.match(key);
  if (cached) {
    const value = Number(await cached.text());
    if (Number.isInteger(value) && value >= 0 && value <= uint32Max) return value;
  }
  const value = await artifactCrc32(bucket, player);
  ctx.waitUntil(caches.default.put(key, new Response(String(value), {
    headers: { "Cache-Control": "public, max-age=31536000, immutable" },
  })).catch(() => undefined));
  return value;
}

function assertZip16Value(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > uint16Max) {
    throw new Error(`${label} exceeds ZIP32 limit`);
  }
}

function assertZip32Value(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > uint32Max) {
    throw new Error(`${label} exceeds ZIP32 limit`);
  }
}

function assertSafeZipSize(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} is not a safe integer`);
  }
}
