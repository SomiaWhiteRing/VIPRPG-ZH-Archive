import { UiFeedbackDOMException, UiFeedbackError } from "@/lib/i18n/feedback";
import { isMessageKey, translate, type MessageKey } from "@/lib/i18n/core";
import { DEFAULT_UI_LOCALE } from "@/lib/i18n/locale";
import { ApiResponseError, requestJson } from "@/lib/ui/api-response";
import { formatBytes, formatDuration } from "@/lib/format";

/// <reference lib="webworker" />

import { clearWebPlayFileRecords, getWebPlayInstallation, listWebPlayInstallations, saveWebPlayFileRecords, saveWebPlayInstallation } from "@/app/play/[workId]/web-play-db";
import { createGamePackWritable, ensureOpfsSupported, readGamePackages, resetGameOpfsDirectory, writeGamePackIndexJson } from "@/app/play/[workId]/web-play-opfs";
import type { WebPlayFileRecord, WebPlayInstallation, WebPlayInstallWorkerInput, WebPlayInstallWorkerOutput, WebPlayMetadata, WebPlayStorageSnapshot, WebPlayStorageKind } from "@/app/play/[workId]/web-play-types";
import { contentTypeForArchivePath } from "@/lib/archive/file-policy";
import { shouldSkipWebPlayLocalWrite } from "@/lib/archive/web-play-local-policy";
import { acquireGameResourceReadLock, withGameResourceWriteLock } from "./web-play-locks";
import { cacheWebPlayCover } from "./web-play-cover";
import { renewGameBucket } from "./web-play-storage";
import { notifyGameResourcesChanged } from "./web-play-events";
import { finishInstallObservation, installObserver, observeInstallTask, startInstallObservation } from "./web-play-install-observer";
import { WebPlayDownload } from "./web-play-download";
import { Crc32 } from "@/lib/archive/crc32";

type LocalZipEntry = {
  name: string;
  flags: number;
  compression: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
};

type WebPlayPackIndex = {
  version: 1;
  archiveVersionId: number;
  manifestSha256: string;
  webPlayRevision?: string;
  webPlayInstallerVersion: string;
  packs: Array<{
    name: string;
    size: number;
  }>;
  files: Record<
    string,
    {
      path: string;
      pack: string;
      offset: number;
      length: number;
      crc32: number;
      contentType: string;
    }
  >;
};

type PackEntryLocation = {
  pack: string;
  offset: number;
};

type ByteChunk = Uint8Array<ArrayBufferLike>;

const canceledPlayKeys = new Set<string>();
const installAbortControllers = new Map<string, AbortController>();
const lastEmitAt = new Map<string, number>();
const zipTextDecoder = new TextDecoder();
const localFileHeaderSignature = 0x04034b50;
const centralDirectorySignature = 0x02014b50;
const endOfCentralDirectorySignature = 0x06054b50;
const zipDataDescriptorFlag = 0x0008;
const zipMethodStore = 0;
const progressEmitIntervalMs = 80;
const diagnosticLogIntervalMs = 5000;
const fileRecordBatchSize = 1000;
const packTargetSizeBytes = 256 * 1024 * 1024;
const packWriteBufferTargetBytes = 1024 * 1024;
const maxInstallAttempts = 3;
const retryBaseDelayMs = 1500;

self.onmessage = (event: MessageEvent<WebPlayInstallWorkerInput>) => {
  const message = event.data;

  if (message.type === "preview") {
    withDeltaPlan(message.metadata, AbortSignal.timeout(30_000), async plan => plan.totals)
      .then(totals => postMessage(totals), () => postMessage(null));
    return;
  }

  if (message.type === "install") {
    startInstallObservation(message);
    canceledPlayKeys.delete(message.metadata.playKey);
    observeInstallTask("install.lock-and-run", () => withGameResourceWriteLock(message.metadata.playKey, () => {
      installObserver?.event("lock.acquired");
      return runInstall(message.metadata, message.storageKind, message.storageSnapshot);
    }), { playKey: message.metadata.playKey }).then(() => {
      notifyGameResourcesChanged();
      finishInstallObservation("finished");
      postMessage({ type: "install-finished" } satisfies WebPlayInstallWorkerOutput);
    }).catch((error: unknown) => {
      finishInstallObservation("rejected");
      postMessage({
        type: "install-rejected",
        message: error instanceof Error ? error.message : "安装失败",
        errorMessage: installErrorMessage(error),
      } satisfies WebPlayInstallWorkerOutput);
    });
    return;
  }

  if (message.type === "cancel") {
    installObserver?.event("cancel.received", { playKey: message.playKey });
    canceledPlayKeys.add(message.playKey);
    installAbortControllers.get(message.playKey)?.abort();
  }
};

async function runInstall(
  metadata: WebPlayMetadata,
  storageKind: WebPlayStorageKind,
  storageSnapshot?: WebPlayStorageSnapshot,
): Promise<void> {
  let installation: WebPlayInstallation = { ...createInitialInstallation(metadata), storageKind };
  const controller = new AbortController();
  installAbortControllers.set(metadata.playKey, controller);

  try {
    assertNotCanceled(metadata.playKey);
    const previous = await observeInstallTask("idb.previous-installation", () => getWebPlayInstallation(metadata.playKey));
    if (previous) await observeInstallTask("opfs.reset-previous", () => resetGameOpfsDirectory(previous));
    // Persist the resource location before writing any files or caching a cover.
    await observeInstallTask("idb.initial-installation", () => saveWebPlayInstallation(installation));
    if (metadata.coverBlobSha256) {
      await observeInstallTask("cover.cache", () => cacheWebPlayCover(metadata.coverBlobSha256!)).catch(() => {});
    }
    installation = await requestStorage(installation, storageSnapshot);

    for (let attempt = 1; attempt <= maxInstallAttempts; attempt += 1) {
      installObserver?.event("attempt.start", { attempt, maxInstallAttempts });
      try {
        installation = await runInstallAttempt({
          metadata,
          installation,
          attempt,
          signal: controller.signal,
        });
        return;
      } catch (error) {
        installObserver?.event("attempt.error", { attempt, error, retryable: isRetryableInstallError(error), canceled: canceledPlayKeys.has(metadata.playKey) });
        if (canceledPlayKeys.has(metadata.playKey) || !isRetryableInstallError(error)) {
          throw error;
        }

        if (attempt >= maxInstallAttempts) {
          throw error;
        }

        const delayMs = retryDelayMs(attempt);
        const message = error instanceof Error ? error.message : "安装失败";

        postInstallationLog(
          metadata.playKey,
          "warning",
          "play.install.log.retry",
          {
            reason: message,
            delay: formatDuration(delayMs, { precision: 2, compact: true }),
            attempt: attempt + 1,
            total: maxInstallAttempts,
          },
          installErrorMessage(error),
        );
        await observeInstallTask("retry.wait", () => delay(delayMs, controller.signal), { attempt, nextAttempt: attempt + 1, delayMs, restartsFromZero: true });
        assertNotCanceled(metadata.playKey);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "安装失败";
    const errorMessage = installErrorMessage(error);
    const failed: WebPlayInstallation = {
      ...((await observeInstallTask("idb.failed-read", () => getWebPlayInstallation(metadata.playKey))) ?? installation),
      status: canceledPlayKeys.has(metadata.playKey) ? "deleted" : "failed",
      updatedAt: new Date().toISOString(),
      error: message,
      errorMessage,
    };

    await observeInstallTask("idb.failed-save", () => saveWebPlayInstallation(failed));
    installObserver?.event("installation", { ...failed });
    postMessage({
      type: "installation",
      installation: failed,
    } satisfies WebPlayInstallWorkerOutput);
    postLog(metadata.playKey, "error", message, errorMessage);
  } finally {
    installAbortControllers.delete(metadata.playKey);
  }
}

async function runInstallAttempt(input: {
  metadata: WebPlayMetadata;
  installation: WebPlayInstallation;
  attempt: number;
  signal: AbortSignal;
}): Promise<WebPlayInstallation> {
  const { metadata, attempt } = input;
  let installation = input.installation;

  assertNotCanceled(metadata.playKey);

  if (attempt > 1) {
    postInstallationLog(
      metadata.playKey,
      "info",
      "play.install.log.reinstall",
      { attempt, total: maxInstallAttempts },
    );
  }

  await observeInstallTask("opfs.reset-attempt", () => resetGameOpfsDirectory(installation), { attempt });
  await observeInstallTask("idb.clear-files", () => clearWebPlayFileRecords(metadata.playKey));

  installation = await persistAndPost(
    {
      ...installation,
      status: "installing",
      phase: "downloading_zip",
      downloadedBytes: 0,
      downloadBytesTotal: 0,
      installedFiles: 0,
      installedBytes: 0,
      reusedFiles: 0,
      reusedBytes: 0,
      currentPath: null,
      error: null,
      updatedAt: new Date().toISOString(),
    },
    true,
  );

  let result = await tryDeltaInstall({ ...input, installation });
  if (!result) {
    const download = new WebPlayDownload(metadata.downloadUrl, input.signal);
    try {
      await observeInstallTask("network.headers", () => download.open(), { url: metadata.downloadUrl });
      installation = await persistAndPost({ ...installation,
        downloadBytesTotal: download.totalBytes ?? metadata.installTotalSizeBytes,
        updatedAt: new Date().toISOString(),
      }, true);
      result = await streamZipToPacks({ metadata, download, installation });
    } finally {
      installObserver?.event("network.end", { reconnects: download.reconnectCount });
      download.close();
    }
  }
  installation = result.installation;

  assertNotCanceled(metadata.playKey);
  installation = await persistAndPost(
    {
      ...installation,
      phase: "writing_index",
      currentPath: "pack-index.json",
      updatedAt: new Date().toISOString(),
    },
    true,
  );
  await observeInstallTask("opfs.write-index", () => writeGamePackIndexJson(installation, JSON.stringify(result.packIndex)), { files: Object.keys(result.packIndex.files).length });

  installation = await persistAndPost(
    {
      ...installation,
      status: "ready",
      phase: "ready",
      readyAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentPath: null,
      error: null,
    },
    true,
  );

  postInstallationLog(
    metadata.playKey,
    "info",
    "play.install.log.ready",
  );

  return installation;
}

type DeltaIndex = {
  schema: number; archiveVersionId: number; workId: number; manifestSha256: string;
  zipSize: number; etag: string; files: Array<{ path: string; offset: number; size: number; crc32: number }>;
};

// Keep the old packs locked only while comparing or copying their contents.
async function withDeltaPlan<T>(
  metadata: WebPlayMetadata, signal: AbortSignal,
  applyPlan: (plan: { index: DeltaIndex; reusable: Map<string, Blob>; totals: { files: number; bytes: number } }) => Promise<T>,
): Promise<T | null> {
  const base = (await listWebPlayInstallations()).filter(row => row.status === "ready" &&
    row.workId === metadata.workId && row.playKey !== metadata.playKey)
    .sort((a, b) => (b.readyAt ?? "").localeCompare(a.readyAt ?? ""))[0];
  if (!base) return null;
  let release: (() => void) | undefined;
  try {
    let packages;
    try {
      release = await acquireGameResourceReadLock(base.playKey, signal);
      packages = await readGamePackages(base, base.archiveVersionId, base.webPlayRevision ?? base.manifestSha256, signal);
    } catch {
      signal.throwIfAborted();
      return null;
    }
    const index = await requestJson<DeltaIndex>(`/api/archive-versions/${metadata.archiveVersionId}/file-index`, { cache: "no-store", signal })
      .catch((error: unknown) => {
        if (error instanceof ApiResponseError && error.status === 404) return null;
        throw error;
      });
    if (!index) return null;
    if (index.schema !== 1 || index.archiveVersionId !== metadata.archiveVersionId || index.workId !== metadata.workId ||
        index.manifestSha256 !== metadata.manifestSha256 || !Number.isSafeInteger(index.zipSize) || index.zipSize <= 0 ||
        typeof index.etag !== "string" || !/^"[^"\r\n]+"$/.test(index.etag) ||
        !Array.isArray(index.files) || index.files.length !== metadata.installTotalFiles) throw new UiFeedbackError("play.install.error.archiveSize");
    const keys = new Set<string>();
    let bytes = 0;
    for (const file of index.files) {
      if (typeof file?.path !== "string" || normalizeZipEntryPath(file.path) !== file.path ||
          file.path.split("/").some(part => Object.hasOwn(Object.prototype, part)) ||
          shouldSkipWebPlayLocalWrite(file.path) || keys.has(packLookupKey(file.path)) ||
          !Number.isSafeInteger(file.size) || file.size < 0 || !Number.isSafeInteger(file.offset) || file.offset < 0 ||
          file.offset + file.size > index.zipSize || !Number.isInteger(file.crc32) || file.crc32 < 0 || file.crc32 > 0xffffffff)
        throw new UiFeedbackError("play.install.error.archiveSize");
      keys.add(packLookupKey(file.path)); bytes += file.size;
    }
    if (bytes !== metadata.installTotalSizeBytes) throw new UiFeedbackError("play.install.error.archiveSize");
    const local = new Map<string, { pack: Blob; start: number; end: number; crc32?: number }>();
    for (const pack of packages) for (const file of pack.metadata.files)
      local.set(packLookupKey(file.filename.slice(1)), { pack: pack.blob, start: file.start, end: file.end, crc32: file.crc32 });
    const totals = { files: 0, bytes: 0 };
    const reusable = new Map<string, Blob>();
    for (const file of index.files) {
      const previous = local.get(packLookupKey(file.path));
      if (previous && previous.end - previous.start === file.size && previous.crc32 === file.crc32) {
        reusable.set(file.path, previous.pack.slice(previous.start, previous.end));
      } else if (file.size) {
        totals.files++;
        totals.bytes += file.size;
      }
    }
    return await applyPlan({ index, reusable, totals });
  } finally { release?.(); }
}

async function tryDeltaInstall(input: {
  metadata: WebPlayMetadata; installation: WebPlayInstallation; signal: AbortSignal;
}): Promise<{ installation: WebPlayInstallation; packIndex: WebPlayPackIndex } | null> {
  const { metadata, signal } = input;
  return withDeltaPlan(metadata, signal, async ({ index, reusable, totals }) => {
    let installation = await persistAndPost({ ...input.installation, phase: "extracting_zip",
      downloadBytesTotal: totals.bytes, downloadFilesTotal: totals.files, downloadedFiles: 0,
      reusedFiles: 0, reusedBytes: 0,
    }, true);
    const writer = new PackWriter(installation), records: WebPlayFileRecord[] = [];
    const packIndex: WebPlayPackIndex = { version: 1, archiveVersionId: metadata.archiveVersionId,
      manifestSha256: metadata.manifestSha256, webPlayRevision: metadata.webPlayRevision, webPlayInstallerVersion: metadata.webPlayInstallerVersion,
      packs: writer.packs, files: {} };
    let damagedLocalFile = false;
    try {
      for (const file of index.files) {
        signal.throwIfAborted();
        const location = await writer.beginEntry(file.size), crc = new Crc32();
        const blob = reusable.get(file.path);
        if (blob) {
          for await (const chunk of blob.stream()) { signal.throwIfAborted(); crc.update(chunk); await writer.write(chunk); }
        } else if (file.size) {
          const download = new WebPlayDownload(metadata.downloadUrl, signal, { ...file, zipSize: index.zipSize, etag: index.etag });
          try {
            await download.open();
            while (true) {
              const chunk = await download.read(); if (chunk.done) break;
              crc.update(chunk.value); await writer.write(chunk.value);
              installation.downloadedBytes += chunk.value.byteLength;
              installation = await persistAndPost({ ...installation, currentPath: file.path, updatedAt: new Date().toISOString() });
            }
          } finally { download.close(); }
        }
        if (crc.digest() !== file.crc32) {
          if (!blob) throw new UiFeedbackError("play.install.error.checkFile", { path: file.path });
          damagedLocalFile = true;
          break;
        }
        packIndex.files[packLookupKey(file.path)] = { path: file.path, ...location, length: file.size,
          crc32: file.crc32, contentType: contentTypeForArchivePath(file.path) };
        records.push({ id: `${metadata.playKey}:${file.path}`, playKey: metadata.playKey,
          path: file.path, size: file.size, updatedAt: new Date().toISOString() });
        installation = await persistAndPost({ ...installation, installedFiles: installation.installedFiles + 1,
          installedBytes: installation.installedBytes + file.size, currentPath: file.path,
          downloadedFiles: (installation.downloadedFiles ?? 0) + Number(!blob && file.size > 0),
          reusedFiles: (installation.reusedFiles ?? 0) + Number(Boolean(blob)),
          reusedBytes: (installation.reusedBytes ?? 0) + (blob ? file.size : 0), updatedAt: new Date().toISOString(),
        });
      }
    } finally { await writer.close(); }
    if (damagedLocalFile) {
      // The partial pack contains corrupt bytes, so restart with a clean ZIP install.
      await resetGameOpfsDirectory(installation);
      return null;
    }
    await saveFileRecordsInBatches(records);
    return { installation: await persistAndPost(installation, true), packIndex };
  });
}

async function requestStorage(
  installation: WebPlayInstallation,
  storageSnapshot?: WebPlayStorageSnapshot,
): Promise<WebPlayInstallation> {
  await observeInstallTask("storage.support", () => ensureOpfsSupported());
  let snapshot = storageSnapshot;

  if (!snapshot) {
    const storage = navigator.storage;
    const estimate = await observeInstallTask("storage.estimate", () => storage.estimate()).catch(() => null);
    // Permission requests belong to the window; the worker only reads status.
    const persisted =
      typeof storage.persisted === "function"
        ? await observeInstallTask("storage.persisted", () => storage.persisted()).catch(() => null)
        : null;

    snapshot = {
      persistedStorage: persisted,
      storageQuotaBytes: estimate?.quota ?? null,
      storageUsageBytes: estimate?.usage ?? null,
    };
  }

  return persistAndPost(
    {
      ...installation,
      phase: "requesting_storage",
      persistedStorage: snapshot.persistedStorage,
      storageQuotaBytes: snapshot.storageQuotaBytes,
      storageUsageBytes: snapshot.storageUsageBytes,
      updatedAt: new Date().toISOString(),
    },
    true,
  );
}

async function streamZipToPacks(input: {
  metadata: WebPlayMetadata;
  download: WebPlayDownload;
  installation: WebPlayInstallation;
}): Promise<{
  installation: WebPlayInstallation;
  packIndex: WebPlayPackIndex;
}> {
  let installation = await persistAndPost(
    {
      ...input.installation,
      phase: "extracting_zip",
      currentPath: null,
      updatedAt: new Date().toISOString(),
    },
    true,
  );
  let downloadedBytes = installation.downloadedBytes;
  let installedFiles = 0;
  let installedBytes = 0;
  let currentPath: string | null = null;
  let lastProgressAt = 0;
  let lastDiagnosticAt = nowMs();
  let progressWrite = Promise.resolve();
  let pendingProgressWrites = 0;
  const fileRecords: WebPlayFileRecord[] = [];
  const packWriter = new PackWriter(installation);
  const packIndex: WebPlayPackIndex = {
    version: 1,
    archiveVersionId: input.metadata.archiveVersionId,
    manifestSha256: input.metadata.manifestSha256, webPlayRevision: input.metadata.webPlayRevision,
    webPlayInstallerVersion: input.metadata.webPlayInstallerVersion,
    packs: packWriter.packs,
    files: {},
  };

  const queueProgress = (force = false) => {
    const now = Date.now();

    if (!force && now - lastProgressAt < progressEmitIntervalMs) {
      return;
    }

    lastProgressAt = now;
    const snapshot = {
      downloadedBytes,
      installedFiles,
      installedBytes,
      currentPath,
      updatedAt: new Date().toISOString(),
    };

    pendingProgressWrites += 1;
    const queuedAt = installObserver ? performance.now() : 0;
    installObserver?.event("progress.queued", { queueDepth: pendingProgressWrites, ...snapshot });
    progressWrite = progressWrite.then(async () => {
      installObserver?.event("progress.dequeued", { queueDepth: pendingProgressWrites, waitMs: performance.now() - queuedAt });
      try {
        installation = await persistAndPost(
          {
            ...installation,
            phase: "extracting_zip",
            downloadedBytes: snapshot.downloadedBytes,
            installedFiles: snapshot.installedFiles,
            installedBytes: snapshot.installedBytes,
            currentPath: snapshot.currentPath,
            updatedAt: snapshot.updatedAt,
          },
          true,
        );
      } finally {
        pendingProgressWrites -= 1;
        installObserver?.event("progress.settled", { queueDepth: pendingProgressWrites });
      }
    });
  };

  const logDiagnostics = (force = false) => {
    const now = nowMs();
    const elapsedMs = now - lastDiagnosticAt;

    if (!force && elapsedMs < diagnosticLogIntervalMs) {
      return;
    }

    postInstallationLog(
      input.metadata.playKey,
      "info",
      "play.install.log.progress",
      {
        downloaded: formatBytes(downloadedBytes, { precision: 2, maximumUnit: "GB" }),
        downloadTotal: formatBytes(installation.downloadBytesTotal || input.metadata.installTotalSizeBytes, { precision: 2, maximumUnit: "GB" }),
        files: installedFiles,
        fileTotal: input.metadata.installTotalFiles,
      },
    );

    lastDiagnosticAt = now;
  };

  const reader = new ZipStreamReader(input.metadata.playKey, input.download, (bytes) => {
    downloadedBytes = bytes;
    queueProgress();
    logDiagnostics();
  });

  postInstallationLog(
    input.metadata.playKey,
    "info",
    "play.install.log.start",
  );

  try {
    while (true) {
      assertNotCanceled(input.metadata.playKey);
      const entry = await observeInstallTask("zip.header", () => reader.readNextEntry(), { offset: reader.offset });

      if (!entry) {
        await observeInstallTask("zip.drain", () => reader.drainToEnd(), { offset: reader.offset });
        break;
      }
      const normalizedPath = normalizeZipEntryPath(entry.name);
      installObserver?.event("zip.entry", { path: normalizedPath ?? entry.name, dataOffset: reader.offset, ...entry, installedFiles });

      if (entry.compression !== zipMethodStore) {
        throw new UiFeedbackError("play.install.error.compression", { path: normalizedPath ?? entry.name });
      }

      if (entry.compressedSize !== entry.uncompressedSize) {
        throw new UiFeedbackError("play.install.error.archiveFileSize", { path: normalizedPath ?? entry.name });
      }

      if (!normalizedPath) {
        await observeInstallTask("zip.skip", () => reader.discardBytes(entry.compressedSize), { path: entry.name, bytes: entry.compressedSize, reason: "directory-or-empty-path" });
        logDiagnostics();
        continue;
      }

      if (shouldSkipWebPlayLocalWrite(normalizedPath)) {
        await observeInstallTask("zip.skip", () => reader.discardBytes(entry.compressedSize), { path: normalizedPath, bytes: entry.compressedSize, reason: "local-file-policy" });
        logDiagnostics();
        continue;
      }

      currentPath = normalizedPath;

      const location = await packWriter.beginEntry(entry.uncompressedSize);
      queueProgress();
      const lookupKey = packLookupKey(normalizedPath);

      if (packIndex.files[lookupKey]) {
        throw new UiFeedbackError("play.install.error.conflict", { path: normalizedPath });
      }

      await observeInstallTask("zip.install-entry", () => reader.pipeBytes(entry.compressedSize, async (chunk) => {
        await packWriter.write(chunk);
      }), { path: normalizedPath, bytes: entry.compressedSize, ...location });

      packIndex.files[lookupKey] = {
        path: normalizedPath,
        pack: location.pack,
        offset: location.offset,
        length: entry.uncompressedSize,
        crc32: entry.crc32,
        contentType: contentTypeForArchivePath(normalizedPath),
      };

      const updatedAt = new Date().toISOString();

      fileRecords.push({
        id: `${input.metadata.playKey}:${normalizedPath}`,
        playKey: input.metadata.playKey,
        path: normalizedPath,
        size: entry.uncompressedSize,
        updatedAt,
      });
      installedFiles += 1;
      installedBytes += entry.uncompressedSize;
      queueProgress();
      logDiagnostics();
    }
  } finally {
    await packWriter.close();
    await observeInstallTask("progress.drain-finally", () => progressWrite, { queueDepth: pendingProgressWrites }).catch(() => undefined);
  }

  queueProgress(true);
  await observeInstallTask("progress.drain", () => progressWrite, { queueDepth: pendingProgressWrites });
  await saveFileRecordsInBatches(fileRecords);
  logDiagnostics(true);

  return {
    installation: await persistAndPost(
      {
        ...installation,
        phase: "extracting_zip",
        totalFiles: installedFiles,
        totalSizeBytes: installedBytes,
        downloadedBytes,
        installedFiles,
        installedBytes,
        currentPath,
        updatedAt: new Date().toISOString(),
      },
      true,
    ),
    packIndex,
  };
}

class PackWriter {
  readonly packs: Array<{ name: string; size: number }> = [];

  private writable: FileSystemWritableFileStream | null = null;
  private currentPack: { name: string; size: number } | null = null;
  private pendingChunks: ByteChunk[] = [];
  private pendingBytes = 0;
  private nextPackIndex = 0;

  constructor(private readonly installation: WebPlayInstallation) {}

  async beginEntry(length: number): Promise<PackEntryLocation> {
    if (
      !this.currentPack ||
      (this.currentPack.size > 0 &&
        this.currentPack.size + length > packTargetSizeBytes)
    ) {
      await this.rotatePack();
    }

    if (!this.currentPack) {
      throw new UiFeedbackError("play.install.error.saveFile");
    }

    return {
      pack: this.currentPack.name,
      offset: this.currentPack.size,
    };
  }

  async write(chunk: ByteChunk): Promise<void> {
    if (!this.currentPack) {
      throw new UiFeedbackError("play.install.error.saveFile");
    }

    this.pendingChunks.push(chunk);
    this.pendingBytes += chunk.byteLength;
    this.currentPack.size += chunk.byteLength;

    if (this.pendingBytes >= packWriteBufferTargetBytes) {
      await this.flush();
    }
  }

  async close(): Promise<void> {
    if (!this.writable) {
      return;
    }

    await this.flush();
    const writable = this.writable;
    const pack = this.currentPack;

    this.writable = null;
    this.currentPack = null;
    await observeInstallTask("opfs.close", () => writable.close(), { pack: pack?.name, bytes: pack?.size });
  }

  private async rotatePack(): Promise<void> {
    await this.close();

    const name = `assets-${String(this.nextPackIndex).padStart(3, "0")}.pack`;

    this.nextPackIndex += 1;
    this.currentPack = { name, size: 0 };
    this.packs.push(this.currentPack);
    this.writable = await observeInstallTask("opfs.create-pack", () => createGamePackWritable({ ...this.installation, updatedAt: new Date().toISOString() }, name), { pack: name });
  }

  private async flush(): Promise<void> {
    if (!this.writable) {
      throw new UiFeedbackError("play.install.error.saveFile");
    }

    if (this.pendingBytes === 0) {
      return;
    }

    const coalesceStarted = installObserver ? performance.now() : 0;
    const bytes = coalesceChunks(this.pendingChunks, this.pendingBytes);
    installObserver?.event("buffer.coalesce", { bytes: bytes.byteLength, chunks: this.pendingChunks.length, durationMs: performance.now() - coalesceStarted });

    this.pendingChunks = [];
    this.pendingBytes = 0;

    const writable = this.writable;
    await observeInstallTask("opfs.write", () => writable.write(bytes), { pack: this.currentPack?.name, bytes: bytes.byteLength, packBytes: this.currentPack?.size });
  }
}

class ZipStreamReader {
  private buffer: ByteChunk = new Uint8Array(0);
  private done = false;
  private downloadedBytes = 0;

  get offset(): number {
    return this.downloadedBytes - this.buffer.byteLength;
  }

  constructor(
    private readonly playKey: string,
    private readonly download: WebPlayDownload,
    private readonly onDownload: (downloadedBytes: number) => void,
  ) {}

  async readNextEntry(): Promise<LocalZipEntry | null> {
    const hasSignature = await this.ensure(4, true);

    if (!hasSignature && this.buffer.byteLength === 0) {
      return null;
    }

    if (this.buffer.byteLength < 4) {
      throw new UiFeedbackError("play.install.error.truncatedHeader");
    }

    const signature = readUint32(this.buffer, 0);

    if (
      signature === centralDirectorySignature ||
      signature === endOfCentralDirectorySignature
    ) {
      return null;
    }

    if (signature !== localFileHeaderSignature) {
      throw new UiFeedbackError("play.install.error.badHeader", { signature: `0x${signature.toString(16)}` });
    }

    const fixed = await this.readBytes(30);
    const flags = readUint16(fixed, 6);
    const compression = readUint16(fixed, 8);
    const crc32 = readUint32(fixed, 14);
    const compressedSize = readUint32(fixed, 18);
    const uncompressedSize = readUint32(fixed, 22);
    const nameLength = readUint16(fixed, 26);
    const extraLength = readUint16(fixed, 28);

    if ((flags & zipDataDescriptorFlag) !== 0) {
      throw new UiFeedbackError("play.install.error.unsupportedZip");
    }

    const nameBytes = await this.readBytes(nameLength);
    const name = decodeZipPath(this.playKey, nameBytes, flags);

    await this.discardBytes(extraLength);

    return {
      name,
      flags,
      compression,
      crc32,
      compressedSize,
      uncompressedSize,
    };
  }

  async discardBytes(length: number): Promise<void> {
    await this.pipeBytes(length, async () => undefined);
  }

  async drainToEnd(): Promise<void> {
    this.consume(this.buffer.byteLength);

    while (!this.done) {
      await this.readChunk();
      this.consume(this.buffer.byteLength);
    }
  }

  async pipeBytes(
    length: number,
    onChunk: (chunk: ByteChunk) => Promise<void>,
  ): Promise<void> {
    let remaining = length;

    while (remaining > 0) {
      if (this.buffer.byteLength === 0) {
        await this.readChunk();
      }

      if (this.buffer.byteLength === 0) {
        throw new UiFeedbackError("play.install.error.entryIncomplete");
      }

      const take = Math.min(remaining, this.buffer.byteLength);
      const chunk = this.buffer.subarray(0, take);

      await onChunk(chunk);
      this.consume(take);
      remaining -= take;
    }
  }

  private async readBytes(length: number): Promise<ByteChunk> {
    await this.ensure(length);

    const bytes = this.buffer.slice(0, length);

    this.consume(length);

    return bytes;
  }

  private async ensure(length: number, allowEof = false): Promise<boolean> {
    while (this.buffer.byteLength < length && !this.done) {
      await this.readChunk();
    }

    if (this.buffer.byteLength < length) {
      if (allowEof) {
        return false;
      }

      throw new UiFeedbackError("play.install.error.zipIncomplete");
    }

    return true;
  }

  private async readChunk(): Promise<void> {
    if (this.done) {
      return;
    }

    const result = await observeInstallTask("network.read", () => this.download.read(), { downloadedBytes: this.downloadedBytes, bufferedBytes: this.buffer.byteLength, offset: this.offset });

    if (result.done) {
      this.done = true;
      return;
    }

    this.downloadedBytes += result.value.byteLength;
    this.onDownload(this.downloadedBytes);
    this.buffer = appendChunk(this.buffer, result.value);
  }

  private consume(length: number): void {
    this.buffer =
      length >= this.buffer.byteLength ? new Uint8Array(0) : this.buffer.subarray(length);
  }
}

function createInitialInstallation(metadata: WebPlayMetadata): WebPlayInstallation {
  const now = new Date().toISOString();

  return {
    workId: metadata.workId,
    playKey: metadata.playKey,
    archiveVersionId: metadata.archiveVersionId,
    manifestSha256: metadata.manifestSha256, webPlayRevision: metadata.webPlayRevision,
    webPlayInstallerVersion: metadata.webPlayInstallerVersion,
    title: metadata.title,
    originalTitle: metadata.originalTitle,
    engineFamily: metadata.engineFamily,
    easyRpg: metadata.easyRpg,
    coverBlobSha256: metadata.coverBlobSha256,
    status: "created",
    phase: "metadata",
    createdAt: now,
    updatedAt: now,
    readyAt: null,
    lastPlayedAt: null,
    totalFiles: metadata.installTotalFiles,
    totalSizeBytes: metadata.installTotalSizeBytes,
    downloadedBytes: 0,
    downloadBytesTotal: 0,
    installedFiles: 0,
    installedBytes: 0,
    currentPath: null,
    persistedStorage: null,
    storageQuotaBytes: null,
    storageUsageBytes: null,
    error: null,
  };
}

async function saveFileRecordsInBatches(
  records: WebPlayFileRecord[],
): Promise<void> {
  for (let offset = 0; offset < records.length; offset += fileRecordBatchSize) {
    const batch = records.slice(offset, offset + fileRecordBatchSize);
    await observeInstallTask("idb.file-records", () => saveWebPlayFileRecords(batch), { offset, count: batch.length });
  }
}

async function persistAndPost(
  installation: WebPlayInstallation,
  force = false,
): Promise<WebPlayInstallation> {
  const now = Date.now();
  const last = lastEmitAt.get(installation.playKey) ?? 0;

  if (!force && now - last < 250) {
    return installation;
  }

  lastEmitAt.set(installation.playKey, now);
  await observeInstallTask("idb.installation", () => saveWebPlayInstallation(installation), { phase: installation.phase, status: installation.status, downloadedBytes: installation.downloadedBytes });
  if (installation.status === "ready") await observeInstallTask("storage.renew-bucket", () => renewGameBucket(installation));
  installObserver?.event("installation", { ...installation });
  postMessage({
    type: "installation",
    installation,
  } satisfies WebPlayInstallWorkerOutput);

  return installation;
}

function normalizeZipEntryPath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");

  if (!normalized || normalized.endsWith("/")) {
    return null;
  }

  if (
    normalized.includes("\0") ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized.endsWith("/..") ||
    normalized === ".." ||
    /^[a-z]+:/i.test(normalized)
  ) {
    throw new UiFeedbackError("play.install.error.invalidPath", { path });
  }

  return normalized
    .split("/")
    .filter(Boolean)
    .join("/");
}

function packLookupKey(path: string): string {
  return path.toLowerCase();
}

function assertNotCanceled(playKey: string): void {
  if (canceledPlayKeys.has(playKey)) {
    throw new UiFeedbackError("play.install.error.canceled");
  }
}

function isRetryableInstallError(error: unknown): boolean {
  if (error instanceof ApiResponseError) {
    return (error.status === 0 && error.code === "network_error") ||
      error.status === 408 || error.status === 429 ||
      (error.status >= 500 && error.status < 600);
  }
  const message = error instanceof Error ? error.message : String(error);

  if (message === "安装已取消。") {
    return false;
  }

  if (/下载 ZIP 失败：HTTP (408|429|5\d\d)/.test(message)) {
    return true;
  }

  if (
    message.includes("ZIP 文件不完整") ||
    message.includes("ZIP 内的文件不完整")
  ) {
    return true;
  }

  const lower = message.toLowerCase();

  return [
    "network error",
    "failed to fetch",
    "load failed",
    "networkerror",
    "the network connection was lost",
    "connection closed",
    "connection reset",
    "err_http2",
    "err_quic",
    "http2 protocol error",
  ].some((pattern) => lower.includes(pattern));
}

function retryDelayMs(attempt: number): number {
  return retryBaseDelayMs * 2 ** Math.max(0, attempt - 1);
}

async function delay(durationMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new UiFeedbackError("play.install.error.canceled");
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new UiFeedbackError("play.install.error.canceled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, durationMs);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function appendChunk(left: ByteChunk, right: ByteChunk): ByteChunk {
  if (left.byteLength === 0) {
    return right;
  }

  const result = new Uint8Array(left.byteLength + right.byteLength);

  result.set(left, 0);
  result.set(right, left.byteLength);

  return result;
}

function coalesceChunks(
  chunks: ByteChunk[],
  totalBytes: number,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function decodeZipPath(playKey: string, bytes: Uint8Array, flags: number): string {
  if ((flags & 0x0800) === 0) {
    postInstallationLog(
      playKey,
      "warning",
      "play.install.log.filenameEncoding",
    );
  }

  return zipTextDecoder.decode(bytes);
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function installErrorMessage(error: unknown) {
  if (error instanceof UiFeedbackError) return { key: error.messageKey, values: error.values };
  if (error instanceof UiFeedbackDOMException) return { key: error.messageKey };
  if (error instanceof DOMException && error.name === "QuotaExceededError") {
    return { key: "play.install.error.quota" as const };
  }
  if (error instanceof ApiResponseError) {
    if (isMessageKey(error.payload.messageKey)) return { key: error.payload.messageKey, values: error.messageValues };
    if (error.code === "network_error") return { key: "play.install.error.network" as const };
    if (error.status === 401) return { key: "core.request.session" as const };
    if (error.status === 403) return { key: "core.request.forbidden" as const };
  }
  if (!(error instanceof Error)) return { key: "play.install.status.failed" as const };
}

function postInstallationLog(
  playKey: string,
  level: "info" | "warning",
  key: MessageKey,
  values?: Record<string, string | number>,
  reasonMessage?: WebPlayInstallation["errorMessage"],
) {
  postLog(playKey, level, translate(DEFAULT_UI_LOCALE, key, values), { key, values }, reasonMessage);
}

function postLog(
  playKey: string,
  level: "info" | "warning" | "error",
  message: string,
  errorMessage?: WebPlayInstallation["errorMessage"],
  reasonMessage?: WebPlayInstallation["errorMessage"],
): void {
  postMessage({
    type: "log",
    playKey,
    level,
    message,
    ...(errorMessage ? { errorMessage } : {}),
    ...(reasonMessage ? { reasonMessage } : {}),
  } satisfies WebPlayInstallWorkerOutput);
}
