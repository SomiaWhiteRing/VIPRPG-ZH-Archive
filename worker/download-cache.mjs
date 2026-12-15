import { sha256Hex } from "../lib/sha256.ts";
// A disposable, cross-colo cache of hot ZIP variants. Direct-mapped segments
// bound storage to 4 GiB even with concurrent writers.
import { downloadCacheMaxBytes, downloadCacheMaxAgeMs, downloadCacheMinR2Gets, downloadCachePrefix, downloadZipBuilderVersion, isDownloadCacheSlotKey } from "../lib/archive/download.ts";

// Store only slot names, never another request's I/O or streams. At most 256
// entries per bucket. Other isolates still rely on recent-object protection.
const pendingWrites = new WeakMap();

// Small files are expensive to reopen individually. Store their local ZIP
// records together, omitting the gaps occupied by large blobs and Player.exe.
// The canonical paths include the ordinary download's game root. Web layouts
// without that prefix can still read the payloads at the same block offsets.
const blockBytes = 4 * 1024 * 1024;
export const smallBlobBytes = 32 * 1024;
const blockSlots = 64;
const encoder = new TextEncoder();

export function planDownloadBlocks(entries, manifestHash, ordinary, gameRoot) {
  const blocks = [];
  let block;
  let previous = -1;
  for (const entry of entries) {
    const offset = ordinary ? entry.webOffset : entry.dataStart;
    if (offset === undefined || entry.storage.kind !== "blob" || !entry.size || entry.size > smallBlobBytes) continue;
    // Cross-profile reuse requires the same ordering of main files.
    if (offset <= previous) return [];
    previous = offset;
    const path = !ordinary && gameRoot ? encoder.encode(gameRoot + "/" + entry.path) : entry.pathBytes;
    const size = 30 + path.length + entry.size;
    if (!block || block.size + size > blockBytes) {
      const index = blocks.length;
      // Reuse the existing v4 key space and GC. Never allocate a second cache
      // namespace, even during an upgrade. Segment reads require cacheDigest.
      const slot = 256 - blockSlots + (parseInt(manifestHash.slice(-8), 16) + index) % blockSlots;
      block = { key: downloadCachePrefix + slot.toString(16) + ".zip",
        identity: `small-v1/${downloadZipBuilderVersion}/${manifestHash}/${index}`,
        size: 0, count: 0 };
      blocks.push(block);
    }
    entry.block = block;
    entry.blockOffset = block.size;
    entry.blockPath = path;
    block.size += size;
    block.count++;
  }
  return blocks;
}

// One active buffer per download. R2 is consulted only when a segment really
// needs building. Reads, writes and metadata failures all have a source fallback.
export async function openDownloadBlock(storage, plan) {
  const { bucket, blocks } = storage;
  const current = { plan, filled: 0 };
  const span = blocks.selected.get(plan);
  if (!span) return current;
  const length = span.end - span.start;
  let object;
  try {
    object = await bucket.get(plan.key, length === plan.size ? undefined : { range: { offset: span.start, length } });
    if (object?.customMetadata?.smallBlock === plan.identity && object.size === plan.size &&
        new Date(object.uploaded).getTime() > Date.now() - downloadCacheMaxAgeMs) {
      const bytes = new Uint8Array(await object.arrayBuffer());
      if (bytes.length === length) {
        current.bytes = bytes;
        current.start = span.start;
      }
      return current;
    }
    await object?.body?.cancel();
  } catch {
    return current;
  }
  // Partial reads never fetch extra source files to warm a block.
  if (length === plan.size && !blocks.outputSlots.has(plan.key) &&
      (!object || Date.now() - new Date(object.uploaded).getTime() >= 60_000)) {
    current.capture = new Uint8Array(plan.size);
  }
  return current;
}

// Only probe a block when the request spans several of its file bodies.
// Reserve a GET and a possible PUT without spending the cold fallback budget.
export function selectDownloadBlocks(storage, cache, size, range, bucket, metrics) {
  const selected = new Map();
  for (const [plan, span] of storage.spans) {
    if (plan.count < 32 || span.count < 8 || storage.cacheBudget < 2) continue;
    selected.set(plan, span);
    storage.cacheBudget -= 2;
  }
  if (!selected.size) return;
  const outputSlots = new Set();
  const start = Math.floor((range?.start ?? 0) / downloadCacheMaxBytes);
  const end = Math.floor((range?.end ?? size - 1) / downloadCacheMaxBytes);
  for (let i = start; i <= end; i++) outputSlots.add(downloadCacheSegment(cache, i * downloadCacheMaxBytes).objectKey);
  storage.blocks = { selected, outputSlots, bucket, metrics };
}

export async function commitDownloadBlock(bucket, current) {
  const { plan, capture } = current;
  current.capture = null;
  let pending = pendingWrites.get(bucket);
  if (!pending) pendingWrites.set(bucket, pending = new Set());
  if (pending.has(plan.key)) return;
  pending.add(plan.key);
  try {
    await bucket.put(plan.key, capture, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { smallBlock: plan.identity },
    });
  } catch (error) {
    console.warn("Small file block cache put failed", error?.message ?? error);
  } finally {
    pending.delete(plan.key);
  }
}

export async function hotDownloadCache(db, cacheKey, estimatedR2GetCount = 0) {
  const row = estimatedR2GetCount >= downloadCacheMinR2Gets ? null : await db.prepare(
    `SELECT full_download_count,range_download_count,interrupted_count,estimated_r2_get_count FROM download_builds WHERE cache_key=? AND last_accessed_at>datetime('now','-1 day')`)
    .bind(cacheKey).first();
  // Expensive variants qualify on their first request. Resumes and interrupted
  // downloads also demonstrate reuse; a completed full download is not required.
  const requests = (row?.full_download_count ?? 0) + (row?.range_download_count ?? 0) + (row?.interrupted_count ?? 0);
  if (requests < 2 && Math.max(estimatedR2GetCount, row?.estimated_r2_get_count ?? 0) < downloadCacheMinR2Gets) return null;
  const digest = await sha256Hex(new TextEncoder().encode(cacheKey));
  return { digest, slots: [downloadCacheSegment({ digest }, 0)] };
}

export function downloadCacheSegment(cache, offset) {
  if (cache.rangeSlot) return cache.rangeSlot;
  const hash = Number.parseInt(cache.digest.slice(0, 8), 16);
  const index = (hash + Math.floor(offset / downloadCacheMaxBytes)) % 256;
  return { objectKey: `${downloadCachePrefix}${index.toString(16).padStart(2, "0")}.zip`, maxBytes: downloadCacheMaxBytes };
}

function cachedInterval(object, cache, maxBytes) {
  if (!(object && object.customMetadata?.cacheDigest === cache.digest &&
    object.size > 0 && object.size <= maxBytes &&
    new Date(object.uploaded).getTime() > Date.now() - downloadCacheMaxAgeMs)) return null;
  const size = Number(object.customMetadata.zipSize);
  const start = Number(object.customMetadata.zipOffset);
  if (!Number.isSafeInteger(size) || !Number.isSafeInteger(start) || start < 0 || size < start + object.size) return null;
  return { size, start, end: start + object.size - 1 };
}

export async function readDownloadCache(bucket, cache, method, rangeHeader, parseRange, ordinary = false) {
  const bounds = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader ?? "");
  const start = Number(bounds?.[1] ?? 0);
  const slot = downloadCacheSegment(cache, start);
  const hit = await readSlot(bucket, { digest: cache.digest, ...slot }, method, rangeHeader, parseRange);
  if (hit || !ordinary || method !== "GET" || !bounds?.[2] || start % blockBytes ||
      Number(bounds[2]) - start + 1 !== blockBytes) return hit;

  // Four aligned 4 MiB requests would otherwise replace each other in the same
  // 16 MiB slot. Prefer the original segment, then spread these exact requests
  // over the existing slots outside the small-file block region.
  const index = (parseInt(cache.digest.slice(0, 8), 16) + start / blockBytes) % (256 - blockSlots);
  cache.rangeSlot = { objectKey: downloadCachePrefix + index.toString(16).padStart(2, "0") + ".zip", maxBytes: blockBytes };
  if (cache.rangeSlot.objectKey === slot.objectKey) return null;
  return readSlot(bucket, { digest: cache.digest, ...cache.rangeSlot }, method, rangeHeader, parseRange);
}

async function readSlot(bucket, cache, method, rangeHeader, parseRange, prepared) {
  // A range needs metadata first. Guard the subsequent GET against another hot
  // variant replacing this slot between HEAD and GET.
  let object;
  let range = null;
  let originalStart;
  if (method === "HEAD" || rangeHeader) {
    object = prepared ?? await bucket.head(cache.objectKey);
    const interval = cachedInterval(object, cache, cache.maxBytes);
    if (!interval) return null;
    if (rangeHeader) {
      range = parseRange(rangeHeader, interval.size);
      if (!range) return { invalidRange: true, size: interval.size };
      if (range.start < interval.start || range.end > interval.end) return null;
      originalStart = interval.start;
      object = await bucket.get(cache.objectKey, {
        range: { offset: range.start - interval.start, length: range.end - range.start + 1 },
        onlyIf: { etagMatches: object.etag },
      });
    }
  } else {
    object = await bucket.get(cache.objectKey);
  }
  const interval = cachedInterval(object, cache, cache.maxBytes);
  if (!interval || (range && (interval.start !== originalStart || range.end > interval.end)) ||
      (method !== "HEAD" && (!object.body ||
      (!range && (interval.start !== 0 || interval.end !== interval.size - 1))))) {
    await object?.body?.cancel();
    return null;
  }
  return { body: object.body, size: interval.size, range,
    estimatedR2GetCount: Number(object.customMetadata.estimatedR2GetCount) };
}

// Share game file bodies across ZIP layouts. Headers and ZIP offsets always belong to the target.
export async function webPlayCacheSource(bucket, request, layout, range, storage, etag, metrics) {
  let budget = storage.cacheBudget;
  const windowBytes = 2 * 1024 * 1024;
  const windows = new Map();
  for (let i = storage.firstLocal; i < storage.lastLocal; i++) {
    const entry = layout.entries[i];
    if (entry.webOffset === undefined || !entry.size) continue;
    const from = entry.webOffset + Math.max(0, (range?.start ?? 0) - entry.dataStart);
    const end = entry.webOffset + Math.min(entry.size, (range?.end ?? layout.size) + 1 - entry.dataStart);
    for (let pos = from; pos < end;) {
      const index = Math.floor(pos / windowBytes);
      const next = Math.min(end, (index + 1) * windowBytes);
      const prior = windows.get(index);
      windows.set(index, { start: Math.min(pos, prior?.start ?? pos), end: Math.max(next, prior?.end ?? next) });
      pos = next;
    }
  }
  // Keep the original source-read budget available for a fully cold fallback.
  // A split at a donor boundary can require an extra source read as well as the cache lookup.
  if (!windows.size || budget < 8) return null;
  const cache = { digest: await sha256Hex(new TextEncoder().encode(new URL(request.url).pathname)) };
  const slots = new Map();
  const buffers = new Map();
  let edgeAvailable;

  async function edgeRange(start, end) {
    const response = await caches.default.match(new Request(request, { headers: { Range: `bytes=${start}-${end - 1}` } }));
    if (response?.status === 206 && response.headers.get("ETag") === etag &&
        response.headers.get("Content-Range") === `bytes ${start}-${end - 1}/${layout.webSize}`) return response;
    await response?.body?.cancel();
    return null;
  }

  async function locate(offset) {
    // Ordinary ZIP cache hits never enter this path. Probe the local edge only once on first use.
    edgeAvailable ??= edgeRange(offset, offset + 1).then(async response => {
      await response?.body?.cancel();
      return Boolean(response);
    }).catch(() => false);
    if (await edgeAvailable) return { start: 0, end: layout.webSize };
    const slot = downloadCacheSegment(cache, offset);
    const index = Math.floor(offset / downloadCacheMaxBytes);
    if (!slots.has(index)) {
      if (--budget < 1) return null;
      slots.set(index, bucket.head(slot.objectKey).then(object => {
        const interval = cachedInterval(object, cache, slot.maxBytes);
        return interval?.size === layout.webSize && Math.floor(interval.start / downloadCacheMaxBytes) === index
          ? { start: interval.start, end: interval.end + 1, slot, object } : null;
      }).catch(() => null));
    }
    return slots.get(index);
  }

  async function load(index, donor) {
    if (buffers.has(index)) return buffers.get(index);
    if (--budget < 1) return null;
    const window = windows.get(index);
    const start = Math.max(window.start, donor.start), end = Math.min(window.end, donor.end);
    const pending = (async () => {
      const object = donor.slot ? await bucket.get(donor.slot.objectKey, {
        range: { offset: start - donor.start, length: end - start }, onlyIf: { etagMatches: donor.object.etag },
      }) : await edgeRange(start, end);
      if (!object?.body) return null;
      if (donor.slot) {
        const interval = cachedInterval(object, cache, donor.slot.maxBytes);
        if (interval?.size !== layout.webSize || interval.start !== donor.start || interval.end + 1 < end) {
          await object.body.cancel();
          return null;
        }
      }
      const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
      return bytes.length === end - start ? { start, bytes } : null;
    })().catch(() => null);
    buffers.set(index, pending);
    if (buffers.size > 2) buffers.delete(buffers.keys().next().value);
    return pending;
  }

  return { async open(offset, size, part, original) {
    const start = offset + (part?.offset ?? 0), end = start + (part?.length ?? size);
    const pieces = [];
    for (let pos = start; pos < end;) {
      const slotEnd = Math.min(end, (Math.floor(pos / downloadCacheMaxBytes) + 1) * downloadCacheMaxBytes);
      const donor = await locate(pos);
      const lo = Math.max(pos, donor?.start ?? slotEnd), hi = Math.min(slotEnd, donor?.end ?? pos);
      if (lo < hi) {
        if (pos < lo) pieces.push({ start: pos, end: lo });
        for (let at = lo; at < hi;) {
          const index = Math.floor(at / windowBytes);
          const next = Math.min(hi, (index + 1) * windowBytes);
          pieces.push({ start: at, end: next, index, donor });
          at = next;
        }
        if (hi < slotEnd) pieces.push({ start: hi, end: slotEnd });
      } else pieces.push({ start: pos, end: slotEnd });
      pos = slotEnd;
    }
    if (!pieces.some(piece => piece.donor) || budget < pieces.length + 1) return original(part);
    budget -= pieces.length - 1;
    let i = 0, reader;
    return new ReadableStream({
      async pull(controller) {
        while (i < pieces.length || reader) {
          if (reader) {
            const chunk = await reader.read();
            if (!chunk.done) { controller.enqueue(chunk.value); return; }
            reader.releaseLock();
            reader = null;
            continue;
          }
          const piece = pieces[i++], length = piece.end - piece.start;
          const window = piece.donor && await load(piece.index, piece.donor);
          if (window) {
            metrics.cachedBytes += length;
            controller.enqueue(window.bytes.subarray(piece.start - window.start, piece.end - window.start));
            return;
          }
          const source = await original(length === size ? null : { offset: piece.start - offset, length });
          if (source instanceof Uint8Array) {
            controller.enqueue(source);
            return;
          }
          reader = source.getReader();
        }
        controller.close();
      },
      async cancel(reason) { await reader?.cancel(reason); },
    }, { highWaterMark: 0 });
  } };
}

export async function createCachedDownloadStream(bucket, readBucket, cache, zipSize, range, build, estimatedR2GetCount, ctx, metrics) {
  const start = range?.start ?? 0;
  const end = range?.end ?? zipSize - 1;
  async function probe(offset) {
    const part = { start: offset, end: Math.min(end, (Math.floor(offset / downloadCacheMaxBytes) + 1) * downloadCacheMaxBytes - 1) };
    const slot = downloadCacheSegment(cache, offset);
    let object;
    let prefetchedHead;
    let prefetchedAt = 0;
    try {
      prefetchedHead = await bucket.head(slot.objectKey);
      prefetchedAt = Date.now();
      object = prefetchedHead;
      const interval = cachedInterval(object, cache, slot.maxBytes);
      if (!interval || interval.size !== zipSize || interval.start > part.start || interval.end < part.end) object = null;
    } catch (error) {
      console.warn("Shared download segment metadata failed", error?.message ?? error);
    }
    return { part, slot, object, prefetchedHead, prefetchedAt };
  }
  // Preserve the all-hit response header. Once one slot is missing the
  // answer is known; probe remaining slots only as the consumer advances.
  const parts = [];
  let next = start;
  while (next <= end) {
    const candidate = await probe(next);
    parts.push(candidate);
    next = candidate.part.end + 1;
    if (!candidate.object) break;
  }
  const { readable, writable } = new FixedLengthStream(end - start + 1);
  const writer = writable.getWriter();
  const completion = (async () => {
    try {
      for (let index = 0, offset = start; offset <= end; index++) {
        const { part, slot, object, prefetchedHead, prefetchedAt } = parts[index] ?? await probe(offset);
        offset = part.end + 1;
        let cached;
        try {
          cached = object && await readSlot(readBucket, { digest: cache.digest, ...slot }, "GET",
            `bytes=${part.start}-${part.end}`, () => part, object);
          if (cached && cached.size !== zipSize) {
            await cached.body?.cancel();
            cached = null;
          }
        } catch (error) {
          console.warn("Shared download segment read failed", error?.message ?? error);
        }
        const length = part.end - part.start + 1;
        // A failed conditional read can mean the slot changed after planning.
        const freshHead = !object && Date.now() - prefetchedAt < 500 ? prefetchedHead : undefined;
        const cacheWriter = cached ? null : await openSegmentWriter(bucket, { digest: cache.digest, slots: [slot] },
          length, estimatedR2GetCount, zipSize, part, ctx, freshHead);
        await pumpSegment(writer, cacheWriter, length, () => cached ? { readable: cached.body } : build(part));
        if (cached) metrics.cachedBytes += length;
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => undefined);
      throw error;
    } finally { writer.releaseLock(); }
  })();
  return { readable, completion, allCached: parts.every((part) => Boolean(part.object)) };
}

export async function writeDownloadCache(bucket, cache, response, estimatedR2GetCount, zipSize, range) {
  const size = Number(response.headers.get("Content-Length"));
  if (!(size > 0 && size <= cache.maxBytes && Number.isSafeInteger(zipSize) &&
      (range ? range.end - range.start + 1 === size && range.start >= 0 && range.end < zipSize : zipSize === size))) {
    await response.body?.cancel();
    return;
  }
  try {
    await bucket.put(cache.objectKey, response.body, {
      httpMetadata: { contentType: "application/zip" },
      customMetadata: { cacheDigest: cache.digest, estimatedR2GetCount: String(estimatedR2GetCount),
        zipSize: String(zipSize), zipOffset: String(range?.start ?? 0) },
    });
  } catch (error) {
    // A rejected PUT may never have consumed its stream. Unblock its writer.
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }
}

async function openSegmentWriter(bucket, cache, size, estimatedR2GetCount, zipSize, range, ctx, prefetchedHead) {
  const slot = cache.slots.find((candidate) => size > 0 && size <= candidate.maxBytes);
  if (!slot) return null;
  let pending = pendingWrites.get(bucket);
  if (!pending) pendingWrites.set(bucket, pending = new Set());
  if (pending.has(slot.objectKey)) return null;
  pending.add(slot.objectKey);
  try {
    // Avoid replacing a freshly completed object across isolates. Also preserve
    // wider intervals of this immutable variant when a concurrent build ends.
    const object = prefetchedHead !== undefined ? prefetchedHead : await bucket.head(slot.objectKey);
    const age = object ? Date.now() - new Date(object.uploaded).getTime() : Infinity;
    const interval = cachedInterval(object, cache, slot.maxBytes);
    if ((slot.maxBytes === blockBytes && age < downloadCacheMaxAgeMs &&
        (object.size > blockBytes || object.size === Number(object.customMetadata?.zipSize))) ||
        age < 1000 || (object?.customMetadata?.cacheDigest !== cache.digest && age < 60_000) ||
        (object?.customMetadata?.smallBlock && age < 3600_000) ||
        (interval && interval.start <= (range?.start ?? 0) && interval.end >= (range?.end ?? zipSize - 1))) {
      pending.delete(slot.objectKey);
      return null;
    }
  } catch (error) {
    pending.delete(slot.objectKey);
    console.warn("Shared download cache write check failed", error?.message ?? error);
    return null;
  }
  const cached = new FixedLengthStream(size);
  const writer = cached.writable.getWriter();
  ctx.waitUntil(writeDownloadCache(bucket, { digest: cache.digest, ...slot },
    new Response(cached.readable, { headers: { "Content-Length": String(size) } }),
    estimatedR2GetCount, zipSize, range).catch(async (error) => {
    await writer.abort(error).catch(() => undefined);
    console.warn("Shared download cache put failed", error?.message ?? error);
  }).finally(() => pending.delete(slot.objectKey)));
  return writer;
}

// Both consumers apply backpressure. A ZIP producer writes directly into the
// public stream; a cached or externally supplied segment already has a reader.
export async function pumpSegment(writer, cacheWriter, length, source) {
  let delivered = 0;
  let reader;
  const sink = {
    closed: writer.closed,
    async write(value) {
      delivered += value.byteLength;
      if (delivered > length) throw new Error("Cached ZIP segment overflow");
      await writer.write(value);
      if (cacheWriter) await cacheWriter.write(value).catch(() => { cacheWriter = null; });
    },
  };
  try {
    const segment = source();
    if (segment.writeTo) {
      await segment.writeTo(sink);
    } else {
      reader = segment.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        await sink.write(value);
      }
      await segment.completion;
    }
    if (delivered !== length) throw new Error("Cached ZIP segment underflow");
    await cacheWriter?.close().catch(() => undefined);
  } catch (error) {
    await Promise.allSettled([reader?.cancel(error), cacheWriter?.abort(error)]);
    throw error;
  } finally {
    reader?.releaseLock();
  }
}

export async function cacheDownloadResponse(bucket, cache, response, estimatedR2GetCount, zipSize, range, ctx, prefetchedHead) {
  const size = Number(response.headers.get("Content-Length"));
  const cacheWriter = await openSegmentWriter(bucket, cache, size, estimatedR2GetCount, zipSize, range, ctx, prefetchedHead);
  if (!cacheWriter) return response;
  const delivered = new FixedLengthStream(size);
  const writer = delivered.writable.getWriter();
  ctx.waitUntil(pumpSegment(writer, cacheWriter, size, () => ({ readable: response.body }))
    .then(() => writer.close(), error => writer.abort(error)).finally(() => writer.releaseLock()));
  return new Response(delivered.readable, { status: response.status, headers: response.headers });
}

export async function sweepDownloadCache(env) {
  const report = { scannedCount: 0, purgedCount: 0, purgedSizeBytes: 0, failedCount: 0, failed: [] };
  let objects;
  try {
    objects = await env.ARCHIVE_BUCKET.list({ prefix: "download-cache/", limit: 1000 });
  } catch (error) {
    report.failedCount++;
    report.failed.push({ key: downloadCachePrefix, error: String(error) });
    return report;
  }
  // Only recognized fixed slots belong to this cache; retain other objects.
  // Prior layouts age out normally and remain available on a code rollback.
  for (const object of objects.objects) {
    if (!isDownloadCacheSlotKey(object.key)) continue;
    report.scannedCount++;
    if (new Date(object.uploaded).getTime() > Date.now() - downloadCacheMaxAgeMs) continue;
    try {
      await env.ARCHIVE_BUCKET.delete(object.key);
      report.purgedCount++;
      report.purgedSizeBytes += object.size;
    } catch (error) {
      report.failedCount++;
      report.failed.push({ key: object.key, error: String(error) });
    }
  }
  return report;
}
