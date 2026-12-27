import { isMessageKey, translate, type MessageKey } from "@/lib/i18n/core";
import { DEFAULT_UI_LOCALE } from "@/lib/i18n/locale";
import { UiFeedbackError } from "@/lib/i18n/feedback";
import { ApiResponseError, apiResponseError, postJson, requestJson, requestResponse, readJsonResponse, type ApiResponsePayload } from "@/lib/ui/api-response";
import { sha256Hex } from "@/lib/sha256";

/// <reference lib="webworker" />

import { zipSync } from "fflate";
import { classifyArchivePath, contentTypeForArchivePath, FILE_POLICY_VERSION, PACKER_VERSION } from "@/lib/archive/file-policy";
import { enumerateUploadSourceFiles, inspectUploadSource, type UploadSourceEntry as SourceFile } from "@/app/upload/archive-source";
import { includeSelectedSaves, remainingExcludedTypes, selectedGameSaves } from "@/lib/archive/bundled-saves";
import { crc32 } from "@/lib/archive/crc32";
import { ResourceReferenceScan } from "@/lib/archive/resource-cleanup";
import { PartyRoomScan } from "@/lib/archive/lcf-reference-scan";
import { MissingResourceScan } from "@/lib/archive/missing-resources";
import { createRtpResolver } from "@/lib/archive/rtp-restore";
import { isSharedPlayerPath } from "@/lib/archive/shared-player";
import { addDetectedManiacPf, addRpg2kV150Engine, applyPartyReview, detectEasyRpgConfig, type EasyRpgConfig } from "@/lib/archive/easyrpg-config";
import type { ArchiveCommitMetadata, ArchiveManifest, ArchiveManifestFile, ArchiveSourceManifest, ExcludedFileTypeSummary } from "@/lib/archive/manifest";
import type { BrowserUploadTaskSnapshot, MetadataBlobUpload, PreparedArchiveSource, UploadRecoveryDraft, UploadFormDraft, UploadSourceKind, UploadTaskCommitResult, UploadTaskPhase, UploadTaskStats, UploadWorkerInput, UploadWorkerOutput } from "@/app/upload/upload-types";
import { deleteUploadDraft, draftKey, putUploadDraft } from "@/app/upload/upload-drafts";

type IncludedFile = {
  path: string;
  pathSortKey: string;
  role: ArchiveManifestFile["role"];
  storageKind: "blob" | "core_pack";
  sha256: string;
  crc32: number;
  size: number;
  mtimeMs: number | null;
  contentType: string;
  packEntryPath: string | null;
  source: SourceFile;
  cachedBytes?: Uint8Array;
};

type BlobObject = {
  sha256: string;
  size: number;
  contentType: string;
  source: SourceFile;
};

type CorePackObject = {
  sha256: string;
  bytes: Uint8Array;
  uncompressedSize: number;
  fileCount: number;
};

type ScanFileResult =
  | {
      kind: "excluded";
      source: SourceFile;
      fileType: string;
    }
  | {
      kind: "included";
      source: SourceFile;
      included: IncludedFile;
    };

type UploadRuntime = {
  task: BrowserUploadTaskSnapshot;
  preparedSource: PreparedArchiveSource | null;
  extraSources?: SourceFile[];
  formDraft?: UploadFormDraft;
  metadata: ArchiveCommitMetadata | null;
  metadataBlobs: MetadataBlobUpload[];
  joining: boolean;
  creatingJob: Promise<BrowserUploadTaskSnapshot> | null;
  transfers: AbortController;
  cancelAttempt: Promise<boolean> | null;
  settled: boolean;
};

type OwnedImportJobState = {
  status: string;
  result: UploadTaskCommitResult | null;
};

const stageWeights: Record<UploadTaskPhase, { base: number; weight: number }> =
  {
    enumerating: { base: 0, weight: 5 },
    hashing: { base: 5, weight: 35 },
    analyzing_resources: { base: 40, weight: 5 },
    building_core_pack: { base: 45, weight: 20 },
    creating_import_job: { base: 65, weight: 3 },
    preflighting: { base: 68, weight: 5 },
    uploading_source: { base: 73, weight: 25 },
    verifying_source: { base: 98, weight: 2 },
    awaiting_metadata: { base: 100, weight: 0 },
    uploading_metadata: { base: 100, weight: 0 },
    committing: { base: 100, weight: 0 },
    completed: { base: 100, weight: 0 },
  };

let currentRuntime: UploadRuntime | null = null;
let lastEmitAt = 0;
const maxHashConcurrency = 16;
const minHashConcurrency = 4;
const hashConcurrencyPerHardwareThread = 2;
const maxUploadConcurrency = 16;
const minUploadConcurrency = 6;
const uploadConcurrencyPerHardwareThread = 2;
const hashByteBudgetBytes = 256 * 1024 * 1024;
// Reuse only verdicts for content hashed by this worker. The scanner bounds
// the map and never stores unresolved candidates or original game bytes.
const partyReviews = new Map<string, boolean>();

self.onmessage = (event: MessageEvent<UploadWorkerInput>) => {
  const message = event.data;

  if (message.type === "select_extras") {
    void selectExtras(message);
    return;
  }
  if (message.type === "extras_source") {
    void reloadExtraSource(message);
    return;
  }

  if (message.type === "save_form_draft") {
    void saveFormDraft(message);
    return;
  }

  if (message.type === "start_source") {
    void startSource(message);
    return;
  }
  if (message.type === "confirm_metadata") {
    void confirmMetadata(message);
    return;
  }
  if (message.type === "revoke_metadata") {
    void revokeMetadata(message.localTaskId);
    return;
  }
  if (message.type === "restore") {
    void restoreDraft(message.draft);
    return;
  }
  if (message.type === "cancel") {
    void cancelRuntime(message.localTaskId);
  }
};

async function startSource(
  message: Extract<UploadWorkerInput, { type: "start_source" }>,
): Promise<void> {
  if (currentRuntime) return;
  const localTaskId = message.localTaskId;
  const now = new Date().toISOString();
  let task = createInitialTask({
    accountId: message.accountId,
    localTaskId,
    sourceKind: message.sourceKind,
    sourceName: message.sourceName,
    targetWorkId: message.targetWorkId,
    now,
  });
  const runtime: UploadRuntime = {
    task,
    preparedSource: null,
    metadata: null,
    metadataBlobs: [],
    joining: false,
    creatingJob: null,
    transfers: new AbortController(),
    cancelAttempt: null,
    settled: false,
  };
  currentRuntime = runtime;

  try {
    task = setPhase(task, "enumerating", 0, null);
    runtime.task = task = emitTask(task, true);
    const source = await enumerateUploadSourceFiles(
      message.files,
      message.sourceKind,
    );
    await waitForCancellation(runtime);
    const sourceFiles = source.files;
    const easyRpg = await detectEasyRpgConfig(sourceFiles);
    if (easyRpg.patches.maniac > 0) {
      const executable = sourceFiles.find(file => file.path.toLowerCase() === "rpg_rt.exe");
      const iniIndex = sourceFiles.findIndex(file => file.path.toLowerCase() === "rpg_rt.ini");
      const ini = sourceFiles[iniIndex];
      if (executable && executable.size <= 64 * 1024 ** 2 && (!ini || ini.size <= 1024 ** 2)) {
        const bytes = addDetectedManiacPf(await executable.bytes(), ini ? await ini.bytes() : null);
        if (bytes) {
          const prepared = { ...(ini ?? { path: "RPG_RT.ini", mtimeMs: null,
            contentType: contentTypeForArchivePath("RPG_RT.ini") }), size: bytes.length, bytes: async () => bytes };
          if (ini) sourceFiles[iniIndex] = prepared;
          else sourceFiles.push(prepared);
        }
      }
    }
    await waitForCancellation(runtime);
    const sourceSize = sourceFiles.reduce((sum, file) => sum + file.size, 0);

    task = {
      ...task,
      sourceName: message.sourceName,
      gameRoot: source.gameRoot,
      stats: {
        ...task.stats,
        sourceFileCount: sourceFiles.length,
        sourceSizeBytes: sourceSize,
      },
    };
    task = setPhase(task, "hashing", 0, null);
    runtime.task = task = emitTask(task, true);

    if (message.useSharedPlayer) {
      const selection = await jsonFetch<{ status: string; artifact?: { format: string } }>(
        "/api/tools/easyrpg-kai/updates/stable/windows-x64", { method: "GET" },
      );
      if (selection.status !== "available" || selection.artifact?.format !== "exe") {
        throw new UiFeedbackError("upload.worker.sharedUnavailable");
      }
    }
    const scan = await scanAndHash(task, sourceFiles, message.useSharedPlayer, message.checkMissingResources, easyRpg);
    runtime.task = task = scan.task;
    await waitForCancellation(runtime);
    try {
      // Choose covers only after cleanup; title and face-sheet metadata still use the original source.
      const prefill = await inspectUploadSource(
        sourceFiles,
        scan.includedFiles.map((file) => file.source),
      );
      prefill.hasManiacPatch ||= easyRpg.patches.maniac > 0;
      prefill.hasUltimateRuntime ||= easyRpg.engine?.startsWith("rpg2k3") ?? false;
      await waitForCancellation(runtime);
      self.postMessage({ type: "source_prefill", prefill } satisfies UploadWorkerOutput);
    } catch (error) {
      if (error instanceof RuntimeSettledError) throw error;
      // Optional title/cover defaults must not prevent an otherwise valid upload.
    }

    const corePack = await buildCorePack(task, scan.coreFiles);
    runtime.task = task = corePack.task;
    await waitForCancellation(runtime);
    task = {
      ...task,
      stats: {
        ...task.stats,
        corePackFileCount: corePack.corePack.fileCount,
        corePackRawSizeBytes: corePack.corePack.uncompressedSize,
        corePackZipSizeBytes: corePack.corePack.bytes.byteLength,
        estimatedR2GetCount: scan.blobObjects.size + 1,
      },
    };
    runtime.task = task = emitTask(task, true);

    await waitForCancellation(runtime);
    const creatingJob = createImportJob(task).then((nextTask) => {
      runtime.task = nextTask;
      return nextTask;
    });
    runtime.creatingJob = creatingJob;
    try {
      task = await creatingJob;
    } finally {
      if (runtime.creatingJob === creatingJob) runtime.creatingJob = null;
    }
    runtime.task = task;
    await waitForCancellation(runtime);
    const preflight = await preflightObjects(
      task,
      [...scan.blobObjects.values()].map((blob) => ({
        sha256: blob.sha256,
        sizeBytes: blob.size,
      })),
      [
        {
          sha256: corePack.corePack.sha256,
          sizeBytes: corePack.corePack.bytes.byteLength,
        },
      ],
    );
    runtime.task = task = preflight.task;
    await waitForCancellation(runtime);

    for (const resource of scan.missingScan?.rtpResources.values() ?? []) {
      // RTP is provisioned in the archive before deployment. Link its fixed SHA
      // without preflighting or uploading it; source-ready still checks the ledger.
      const source: SourceFile = { path: resource.path, size: resource.size, mtimeMs: null,
        contentType: contentTypeForArchivePath(resource.path), bytes: async () => {
          throw new UiFeedbackError("upload.worker.rtpUnavailable", { path: resource.path });
        } };
      scan.includedFiles.push({ ...resource, pathSortKey: resource.path.toLowerCase(), role: "asset",
        storageKind: "blob", mtimeMs: null, contentType: source.contentType, packEntryPath: null, source });
      const isNewBlob = !scan.blobObjects.has(resource.sha256);
      if (isNewBlob) scan.blobObjects.set(resource.sha256, {
        sha256: resource.sha256, size: resource.size, contentType: source.contentType, source,
      });
      // Preserve source = included + excluded in the prepared manifest.
      task = { ...task, stats: { ...task.stats,
        sourceFileCount: task.stats.sourceFileCount + 1,
        sourceSizeBytes: task.stats.sourceSizeBytes + resource.size,
        includedFileCount: task.stats.includedFileCount + 1,
        includedSizeBytes: task.stats.includedSizeBytes + resource.size,
        uniqueBlobCount: task.stats.uniqueBlobCount + Number(isNewBlob),
        uniqueBlobSizeBytes: task.stats.uniqueBlobSizeBytes + (isNewBlob ? resource.size : 0),
        estimatedR2GetCount: task.stats.estimatedR2GetCount + Number(isNewBlob),
      } };
    }
    scan.includedFiles.sort((a, b) => a.pathSortKey.localeCompare(b.pathSortKey));
    task = { ...task, stats: { ...task.stats,
      restoredRtpFiles: [...scan.missingScan?.rtpResources.values() ?? []]
        .map(({ path, size, sha256 }) => ({ path, size, sha256 }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    } };
    if (message.checkMissingResources && scan.missingScan) {
      task = { ...task, stats: { ...task.stats,
        missingResources: scan.missingScan.finish(new Set(
          [...scan.missingScan.rtpResources.values()].map((file) => file.sha256),
        )) } };
    }
    runtime.task = task = emitTask(task, true);

    task = await uploadMissingObjects({
      task,
      signal: runtime.transfers.signal,
      blobObjects: scan.blobObjects,
      corePack: corePack.corePack,
      missingBlobs: preflight.missingBlobs,
      missingCorePacks: preflight.missingCorePacks,
    });

    runtime.task = task;
    await waitForCancellation(runtime);
    const preparedSource: PreparedArchiveSource = {
      easyRpg,
      gameRoot: source.gameRoot,
      useSharedPlayer: message.useSharedPlayer,
      sourceKind: message.sourceKind,
      sourceName: task.sourceName,
      files: toManifestFiles(scan.includedFiles),
      corePack: {
        sha256: corePack.corePack.sha256,
        size: corePack.corePack.bytes.byteLength,
        uncompressedSize: corePack.corePack.uncompressedSize,
        fileCount: corePack.corePack.fileCount,
      },
      stats: task.stats,
    };
    runtime.extraSources = extraSourceFiles(source, preparedSource);
    publishExtraCandidates(runtime);
    await markSourceReady(task.serverImportJobId, preparedSource);
    await waitForCancellation(runtime);
    runtime.preparedSource = preparedSource;
    runtime.task = task = {
      ...setPhase(task, "awaiting_metadata", 1, null),
      status: "waiting",
      sourceReady: true,
    };
    runtime.task = emitTask(task, true);
    await saveRuntimeDraft(runtime);
    await tryJoin(runtime);
  } catch (error) {
    if (error instanceof RuntimeSettledError || runtime.settled) return;
    if (runtime.cancelAttempt && (await runtime.cancelAttempt)) return;
    await failRuntime(runtime, error);
  }
}

function publishExtraCandidates(runtime: UploadRuntime): void {
  const candidates = new Map([...(runtime.task.extras ?? []), ...(runtime.preparedSource?.extras ?? [])].map(file => [file.path, { path: file.path, size: file.size }]));
  for (const file of runtime.extraSources ?? []) candidates.set(file.path, { path: file.path, size: file.size });
  self.postMessage({ type: "extra_candidates", candidates: [...candidates.values()].sort((a, b) => a.path.localeCompare(b.path)),
    available: runtime.extraSources !== undefined } satisfies UploadWorkerOutput);
}

function extraSourceFiles(source: Awaited<ReturnType<typeof enumerateUploadSourceFiles>>, prepared: PreparedArchiveSource) {
  // Older drafts from wrapped archives kept only files below the LMT, with its prefix removed.
  const root = prepared.gameRoot;
  if (root !== undefined && root !== source.gameRoot) throw new UiFeedbackError("upload.extras.reloadError");
  const included = new Set(prepared.files.map(file => file.path.normalize("NFC").toLowerCase()));
  const extras = source.files.filter(file =>
    !included.has(file.path.normalize("NFC").toLowerCase()) && !isSharedPlayerPath(file.path));
  return root ? [...source.outside, ...extras.map(file => ({ ...file, path: root + "/" + file.path }))] : extras;
}

async function reloadExtraSource(message: Extract<UploadWorkerInput, { type: "extras_source" }>): Promise<void> {
  const runtime = runtimeFor(message.localTaskId);
  if (!runtime?.preparedSource || runtime.task.commitStarted || runtime.task.extrasBusy || runtime.settled) return;
  runtime.task = emitTask({ ...runtime.task, extrasBusy: true, extrasError: null, extrasErrorMessage: null }, true);
  try {
    const files = await enumerateUploadSourceFiles(message.files, message.sourceKind);
    await waitForCancellation(runtime);
    runtime.extraSources = extraSourceFiles(files, runtime.preparedSource);
    runtime.task = { ...runtime.task, ...extraSourceError(runtime) };
    publishExtraCandidates(runtime);
  } catch (error) {
    if (runtime.settled) return;
    const failure = error instanceof Error ? error : new UiFeedbackError("upload.extras.reloadError");
    runtime.task = {
      ...runtime.task,
      extrasError: failure.message,
      extrasErrorMessage: failure instanceof UiFeedbackError ? { key: failure.messageKey, values: failure.values } : null,
    };
  } finally {
    if (!runtime.settled) runtime.task = emitTask({ ...runtime.task, extrasBusy: false }, true);
  }
}

function extraSourceError(runtime: UploadRuntime): Pick<BrowserUploadTaskSnapshot, "extrasError" | "extrasErrorMessage"> {
  const missing = runtime.task.extras?.find(file =>
    !runtime.preparedSource?.extras?.some(uploaded => uploaded.path === file.path) &&
    !runtime.extraSources?.some(source => source.path === file.path));
  if (!missing) return { extrasError: null, extrasErrorMessage: null };
  const error = new UiFeedbackError("upload.extras.missingSource", { path: missing.path });
  return { extrasError: error.message, extrasErrorMessage: { key: error.messageKey, values: error.values } };
}

async function selectExtras(message: Extract<UploadWorkerInput, { type: "select_extras" }>): Promise<void> {
  const runtime = runtimeFor(message.localTaskId);
  if (!runtime?.preparedSource || runtime.task.commitStarted || runtime.task.extrasBusy || runtime.settled) return;
  const candidates = new Map([
    ...(runtime.task.extras ?? []), ...(runtime.preparedSource.extras ?? []), ...(runtime.extraSources ?? []),
  ].map(file => [file.path, { path: file.path, size: file.size }]));
  runtime.task = { ...runtime.task, extras: [...new Set(message.paths)].flatMap(path => {
    const file = candidates.get(path);
    return file ? [file] : [];
  }) };
  runtime.task = emitTask({ ...runtime.task, ...extraSourceError(runtime) }, true);
  try {
    await saveRuntimeDraft(runtime);
  } catch {
    postMessage({ type: "draft_save_error", message: "追加文件选择保存失败，请勿刷新或关闭页面。", messageKey: "upload.draft.extrasSaveFailed" } satisfies UploadWorkerOutput);
  }
}

async function saveFormDraft(
  message: Extract<UploadWorkerInput, { type: "save_form_draft" }>,
): Promise<void> {
  const runtime = runtimeFor(message.localTaskId);
  if (
    !runtime ||
    runtime.settled ||
    runtime.cancelAttempt ||
    runtime.task.commitStarted ||
    runtime.task.metadataConfirmed ||
    isTerminal(runtime.task.status)
  )
    return;
  runtime.formDraft = message.formDraft;
  try {
    await saveRuntimeDraft(runtime);
  } catch {
    postMessage({
      type: "draft_save_error",
      message: "作品资料草稿自动保存失败，请勿刷新或关闭页面。", messageKey: "upload.draft.autoSaveFailed",
    } satisfies UploadWorkerOutput);
  }
}

async function confirmMetadata(
  message: Extract<UploadWorkerInput, { type: "confirm_metadata" }>,
): Promise<void> {
  const runtime = runtimeFor(message.localTaskId);
  if (
    !runtime ||
    runtime.cancelAttempt ||
    runtime.task.commitStarted ||
    runtime.task.extrasBusy ||
    Boolean(runtime.task.extrasError) ||
    isTerminal(runtime.task.status)
  )
    return;
  runtime.metadata = message.metadata;
  runtime.metadataBlobs = message.metadataBlobs;
  runtime.task = emitTask(
    { ...runtime.task, metadataConfirmed: true, error: null, errorMessage: null, terminalPending: null },
    true,
  );
  if (runtime.preparedSource) await saveRuntimeDraft(runtime);
  await tryJoin(runtime);
}

async function revokeMetadata(localTaskId: string): Promise<void> {
  const runtime = runtimeFor(localTaskId);
  if (
    !runtime ||
    runtime.cancelAttempt ||
    runtime.task.commitStarted ||
    isTerminal(runtime.task.status)
  )
    return;
  runtime.metadata = null;
  runtime.metadataBlobs = [];
  runtime.task = emitTask(
    {
      ...runtime.task,
      metadataConfirmed: false,
      status: runtime.task.sourceReady ? "waiting" : "running",
    },
    true,
  );
  if (runtime.preparedSource) await saveRuntimeDraft(runtime);
}

async function restoreDraft(draft: UploadRecoveryDraft): Promise<void> {
  if (currentRuntime) return;
  const task = createInitialTask({
    accountId: draft.accountId,
    localTaskId: draft.localTaskId,
    sourceKind: draft.preparedSource.sourceKind,
    sourceName: draft.preparedSource.sourceName,
    targetWorkId: draft.targetWorkId,
    now: draft.createdAt,
  });
  const runtime: UploadRuntime = {
    task: {
      ...task,
      serverImportJobId: draft.serverImportJobId,
      status: "waiting",
      phase: "awaiting_metadata",
      sourceReady: true,
      metadataConfirmed: false,
      gameRoot: draft.preparedSource.gameRoot,
      stats: draft.preparedSource.stats,
      extras: draft.selectedExtras ?? draft.preparedSource.extras?.map(({ path, size }) => ({ path, size })),
      progress: { ...task.progress, percent: 100 },
    },
    preparedSource: draft.preparedSource,
    formDraft: draft.formDraft,
    // The form restores the saved metadata separately. Resuming a draft must
    // not reactivate the earlier publish confirmation through emitTask.
    metadata: null,
    metadataBlobs: draft.metadataBlobs,
    joining: false,
    creatingJob: null,
    transfers: new AbortController(),
    cancelAttempt: null,
    settled: false,
  };
  currentRuntime = runtime;
  try {
    // An interrupted extras update may have reached source-ready before the
    // browser saved its draft. Restore the exact saved selection before joining.
    await markSourceReady(draft.serverImportJobId, draft.preparedSource);
    await waitForCancellation(runtime);
    runtime.task = emitTask({ ...runtime.task, ...extraSourceError(runtime) }, true);
    publishExtraCandidates(runtime);
    await tryJoin(runtime);
  } catch (error) {
    if (error instanceof RuntimeSettledError || runtime.settled) return;
    if (runtime.cancelAttempt && (await runtime.cancelAttempt)) return;
    await failRuntime(runtime, error);
  }
}

async function tryJoin(runtime: UploadRuntime): Promise<void> {
  if (
    runtime.joining ||
    runtime.task.extrasBusy ||
    Boolean(runtime.task.extrasError) ||
    !runtime.preparedSource ||
    !runtime.metadata ||
    !runtime.task.metadataConfirmed ||
    !runtime.task.serverImportJobId ||
    runtime.cancelAttempt ||
    runtime.settled ||
    isTerminal(runtime.task.status)
  )
    return;
  await waitForCancellation(runtime);
  const importJobId = runtime.task.serverImportJobId;
  let preparedSource = runtime.preparedSource;
  const metadata = runtime.metadata;
  runtime.joining = true;
  runtime.task = {
    ...setPhase(runtime.task, "uploading_metadata", 0, null),
    commitStarted: true,
  };
  runtime.task = emitTask(runtime.task, true);
  try {
    await markMetadataReady(importJobId);
    await waitForCancellation(runtime);
    if (runtime.task.extras !== undefined) {
      const selected = runtime.task.extras;
      const extras: ArchiveManifestFile[] = [];
      runtime.task = emitTask({ ...runtime.task, extrasBusy: true, extrasProgress: { completed: 0, total: selected.length } }, true);
      for (const { path } of selected) {
        await waitForCancellation(runtime);
        const existing = preparedSource.extras?.find(file => file.path === path);
        if (existing) extras.push(existing);
        else {
          const file = runtime.extraSources!.find(file => file.path === path)!;
          runtime.task = emitTask({ ...runtime.task, progress: { percent: 100, currentPath: path } }, true);
          const bytes = await file.bytes();
          const sha256 = await sha256Hex(asArrayBufferView(bytes));
          await putUploadObject(`/api/blobs/${sha256}`, importJobId, asArrayBufferView(bytes),
            { "content-type": "application/octet-stream" }, runtime.transfers.signal);
          extras.push({ path, pathSortKey: path.toLowerCase(), role: "other", sha256, crc32: crc32(bytes),
            size: bytes.byteLength, mtimeMs: file.mtimeMs, storage: { kind: "blob", blobSha256: sha256 } });
        }
        runtime.task = emitTask({ ...runtime.task, extrasProgress: { completed: extras.length, total: selected.length } }, true);
      }
      preparedSource = { ...preparedSource, extras: extras.sort((a, b) => a.pathSortKey.localeCompare(b.pathSortKey)) };
      await markSourceReady(importJobId, preparedSource);
      await waitForCancellation(runtime);
      runtime.preparedSource = preparedSource;
      runtime.task = emitTask({ ...runtime.task, extrasBusy: false, progress: { percent: 100, currentPath: null } }, true);
      await saveRuntimeDraft(runtime);
      await markMetadataReady(importJobId);
    }
    const sourceBlobSha256s = new Set(
      [...preparedSource.files, ...(preparedSource.extras ?? [])].flatMap((file) =>
        file.storage.kind === "blob" ? [file.storage.blobSha256] : [],
      ),
    );
    await uploadMetadataBlobs(
      runtime.metadataBlobs,
      importJobId,
      runtime.transfers.signal,
      sourceBlobSha256s,
      new Set((metadata.characters ?? []).flatMap((credit) => [
        ...credit.faceSheetBlobSha256s,
        ...(credit.portrait ? [credit.portrait.blobSha256] : []),
      ])),
    );
    await waitForCancellation(runtime);
    const manifestResult = await buildManifest(preparedSource, metadata);
    await waitForCancellation(runtime);
    runtime.task = setPhase(runtime.task, "committing", 0, null);
    runtime.task = emitTask(runtime.task, true);
    const result = await commitTask(
      importJobId,
      manifestResult.manifestSha256,
      manifestResult.manifestJson,
      metadata,
      remainingExcludedTypes(preparedSource.stats.excludedFileTypes,
        selectedGameSaves(preparedSource.extras, preparedSource.gameRoot)),
    );
    await settleRuntime(runtime, {
      ...runtime.task,
      status: "completed",
      phase: "completed",
      error: null, errorMessage: null, terminalPending: null,
      result,
      progress: { ...runtime.task.progress, percent: 100, currentPath: null },
    });
  } catch (error) {
    if (error instanceof RuntimeSettledError || runtime.settled) return;
    if (runtime.cancelAttempt && (await runtime.cancelAttempt)) return;
    await failRuntime(runtime, error);
  } finally {
    runtime.joining = false;
  }
}

async function cancelRuntime(localTaskId: string): Promise<void> {
  const runtime = runtimeFor(localTaskId);
  if (!runtime || runtime.settled) return;
  if (runtime.task.phase === "committing" || isTerminal(runtime.task.status)) {
    await rejectCancellation(
      runtime,
      "upload.draft.cancelLocked",
    );
    return;
  }
  if (runtime.cancelAttempt) return;
  const attempt = performCancellation(runtime);
  runtime.cancelAttempt = attempt;
  try {
    await attempt;
  } finally {
    if (runtime.cancelAttempt === attempt) runtime.cancelAttempt = null;
  }
}

async function performCancellation(runtime: UploadRuntime): Promise<boolean> {
  if (runtime.creatingJob) {
    await runtime.creatingJob.catch(() => null);
  }
  if (runtime.settled) return true;
  if (runtime.task.phase === "committing") {
    await rejectCancellation(
      runtime,
      "upload.draft.cancelLocked",
    );
    return false;
  }
  const importJobId = runtime.task.serverImportJobId;
  if (!importJobId) {
    await settleRuntime(runtime, {
      ...runtime.task,
      status: "canceled",
      error: null, errorMessage: null, terminalPending: null,
    });
    return true;
  }

  const state = await requestTerminalTransition(
    importJobId,
    "cancel",
    undefined,
    "canceled",
  );
  if (!state || !isTerminalImportJobStatus(state.status)) {
    await rejectCancellation(
      runtime,
      "upload.worker.cancelPending",
    );
    return false;
  }
  await settleRuntime(runtime, terminalTaskFromState(
    runtime.task,
    state,
    translate(DEFAULT_UI_LOCALE, "upload.worker.terminal"),
    { key: "upload.worker.terminal" },
  ));
  return true;
}

async function rejectCancellation(
  runtime: UploadRuntime,
  messageKey: MessageKey,
): Promise<void> {
  const message = new UiFeedbackError(messageKey).message;
  runtime.task = emitTask(
    {
      ...runtime.task,
      error: message,
      errorMessage: { key: messageKey },
      terminalPending: null,
    },
    true,
  );
  postMessage({
    type: "cancel_rejected",
    task: runtime.task,
    message,
  } satisfies UploadWorkerOutput);
}

async function failRuntime(
  runtime: UploadRuntime,
  error: unknown,
): Promise<void> {
  if (runtime.settled) return;
  runtime.transfers.abort();
  const failure = error instanceof Error ? error : new UiFeedbackError("upload.worker.failed");
  const message = failure.message;
  const errorMessage = failure instanceof UiFeedbackError
    ? { key: failure.messageKey, values: failure.values }
    : failure instanceof ApiResponseError && isMessageKey(failure.payload.messageKey)
      ? { key: failure.payload.messageKey, values: failure.messageValues }
      : null;
  let state: OwnedImportJobState | null = null;
  if (runtime.task.serverImportJobId) {
    state = await requestTerminalTransition(
      runtime.task.serverImportJobId,
      "fail",
      { message, stage: runtime.task.phase },
      "failed",
    );
  }
  if (!runtime.task.serverImportJobId) {
    await settleRuntime(runtime, {
      ...runtime.task,
      status: "failed",
      error: message,
      errorMessage,
      terminalPending: null,
    });
    return;
  }
  if (state && isTerminalImportJobStatus(state.status)) {
    await settleRuntime(
      runtime,
      terminalTaskFromState(runtime.task, state, message, errorMessage),
    );
    return;
  }

  const terminalPendingKey = runtime.preparedSource
    ? "upload.worker.terminalPendingDraft"
    : "upload.worker.terminalPendingCancel";
  runtime.task = emitTask(
    {
      ...runtime.task,
      status: runtime.preparedSource ? "waiting" : "running",
      errorMessage,
      terminalPending: { key: terminalPendingKey, reason: message },
      error: translate(DEFAULT_UI_LOCALE, terminalPendingKey, { reason: message }),
    },
    true,
  );
  if (runtime.preparedSource) await saveRuntimeDraft(runtime);
}

function terminalTaskFromState(
  task: BrowserUploadTaskSnapshot,
  state: OwnedImportJobState,
  fallbackError: string,
  errorMessage: BrowserUploadTaskSnapshot["errorMessage"] = null,
): BrowserUploadTaskSnapshot {
  if (state.status === "completed") {
    return {
      ...task,
      status: "completed",
      phase: "completed",
      error: null, errorMessage: null, terminalPending: null,
      result: state.result,
      progress: { ...task.progress, percent: 100, currentPath: null },
    };
  }
  if (state.status === "canceled") {
    return { ...task, status: "canceled", error: null, errorMessage: null, terminalPending: null };
  }
  return { ...task, status: "failed", error: fallbackError, errorMessage, terminalPending: null };
}

async function scanAndHash(
  initialTask: BrowserUploadTaskSnapshot,
  sourceFiles: SourceFile[],
  useSharedPlayer: boolean,
  checkMissingResources: boolean,
  easyRpg: EasyRpgConfig,
): Promise<{
  task: BrowserUploadTaskSnapshot;
  includedFiles: IncludedFile[];
  coreFiles: IncludedFile[];
  blobObjects: Map<string, BlobObject>;
  missingScan: MissingResourceScan | null;
}> {
  let task = initialTask;
  let missingScan: MissingResourceScan | null = null;
  const players = useSharedPlayer ? sourceFiles.filter((file) => isSharedPlayerPath(file.path)) : [];
  if (players.length > 1) throw new UiFeedbackError("upload.worker.duplicatePlayer");
  const player = players[0];
  task = { ...task, stats: { ...task.stats, sharedPlayer: player
    ? { path: player.path, size: player.size }
    : useSharedPlayer ? { path: "Player.exe", size: 0, added: true } : null } };
  let includedFiles: IncludedFile[] = [];
  const coreFiles: IncludedFile[] = [];
  const blobObjects = new Map<string, BlobObject>();
  const excluded = new Map<string, ExcludedFileTypeSummary>();
  let processedBytes = 0;
  let processedFiles = 0;
  let includedSize = 0;
  let excludedSize = 0;
  let recordResult = Promise.resolve();

  await runWithByteBudget(
    sourceFiles,
    resolveHashConcurrency(),
    hashByteBudgetBytes,
    async (source): Promise<ScanFileResult> => source === player
      ? { kind: "excluded", source, fileType: "shared-player" }
      : scanOneFile(task.localTaskId, source),
    async (result) => {
      recordResult = recordResult.then(async () => {
        processedFiles += 1;
        processedBytes += result.source.size;

        if (result.kind === "excluded") {
          excludedSize += result.source.size;
          addExcluded(excluded, result.fileType, result.source);
        } else {
          includedFiles.push(result.included);
          includedSize += result.included.size;

          if (result.included.storageKind === "core_pack") {
            coreFiles.push(result.included);
          }
        }

        task = updateHashProgress(task, {
          processedBytes,
          currentPath: result.source.path,
          includedFileCount: includedFiles.length,
          includedSizeBytes: includedSize,
          excludedFileCount: processedFiles - includedFiles.length,
          excludedSizeBytes: excludedSize,
          excludedFileTypes: [...excluded.values()],
        });
        task = emitTask(task);
      });

      await recordResult;
    },
  );

  await recordResult;

  {
    task = emitTask(setPhase(task, "analyzing_resources", 0, null), true);
    const references = new ResourceReferenceScan(includedFiles, easyRpg.patches.maniac > 0);
    const ini = includedFiles.find((file) => file.path.toLowerCase() === "rpg_rt.ini");
    const missing = new MissingResourceScan(
      includedFiles, ini && (ini.cachedBytes ?? await ini.source.bytes()), createRtpResolver(sourceFiles, easyRpg.engine),
    );
    missingScan = missing;
    let easyIniBytes: Uint8Array | null = null;
    const partyRoom = new PartyRoomScan(partyReviews);
    for (let index = 0; index < includedFiles.length; index++) {
      const file = includedFiles[index];
      // Reuse completed resource visits. A single bounded fallback covers all
      // remaining candidates, including files skipped by resource analysis.
      if (!references.needsScan && !missing.scanner.needsScan && file.pathSortKey !== "easyrpg.ini" &&
          !partyRoom.needsEntry(file.path)) continue;
      if (/\.(?:ldb|lmt|lmu)$/i.test(file.path) || /^rpg_rt\.ini$/i.test(file.path) ||
          (/^easyrpg\.ini$/i.test(file.path) && file.size <= 1024 ** 2)) {
        assertRuntimeActive(task.localTaskId);
        const bytes = file.cachedBytes ?? await file.source.bytes();
        if (file.pathSortKey === "easyrpg.ini") easyIniBytes = bytes;
        references.consume(file.path, bytes);
        const observed = missing.scanner.consume(file.path, bytes);
        partyRoom.consume(file.path, bytes, file.sha256, observed);
        task = emitTask(setPhase(task, "analyzing_resources", (index + 1) / includedFiles.length, file.path));
        // Let cancellation messages run even when all core bytes are already cached.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    const resourceCleanup = references.finish();
    const easyIni = easyIniBytes ?? (includedFiles.some(file => file.pathSortKey === "easyrpg.ini") ? undefined : null);
    if (!applyPartyReview(easyRpg, easyIni, partyRoom.result)) {
      throw new UiFeedbackError("upload.error.partyReviewPending");
    }
    if (missing.scanner.hasRpg2kV150Input) {
      const index = includedFiles.findIndex(file => file.pathSortKey === "easyrpg.ini");
      const existing = includedFiles[index];
      const bytes = existing && !easyIniBytes ? null : addRpg2kV150Engine(easyRpg, easyIniBytes);
      if (bytes) {
        const path = existing?.path ?? "EasyRPG.ini";
        const source = { path, size: bytes.length, mtimeMs: existing?.mtimeMs ?? null,
          contentType: contentTypeForArchivePath(path), bytes: async () => bytes };
        const result = await scanOneFile(task.localTaskId, source);
        if (result.kind === "included") {
          if (existing) {
            includedFiles[index] = result.included;
            sourceFiles[sourceFiles.indexOf(existing.source)] = source;
          } else {
            includedFiles.push(result.included);
            sourceFiles.push(source);
          }
          const delta = bytes.length - (existing?.size ?? 0);
          includedSize += delta;
          task = { ...task, stats: { ...task.stats, sourceFileCount: sourceFiles.length,
            sourceSizeBytes: task.stats.sourceSizeBytes + delta } };
          easyRpg.engine = "rpg2kv150";
          easyRpg.engineSource = "config";
        }
      }
    }
    const removed = new Set(resourceCleanup.excluded.map((file) => file.path));
    for (const file of includedFiles) {
      if (!removed.has(file.path)) continue;
      includedSize -= file.size;
      excludedSize += file.size;
      addExcluded(excluded, "unused-resource", file.source);
    }
    includedFiles = includedFiles.filter((file) => !removed.has(file.path));
    // The checkbox controls diagnostics only; automatic RTP restoration is
    // always enabled. Do not expose missing-file warnings in silent mode.
    task = { ...task, stats: { ...task.stats, resourceCleanup,
      missingResources: checkMissingResources ? missing.finish() : null,
    } };
  }

  includedFiles.sort((a, b) => a.pathSortKey.localeCompare(b.pathSortKey));
  coreFiles.sort((a, b) => a.pathSortKey.localeCompare(b.pathSortKey));

  for (const included of includedFiles) {
    if (included.storageKind !== "blob" || blobObjects.has(included.sha256)) {
      continue;
    }

    blobObjects.set(included.sha256, {
      sha256: included.sha256,
      size: included.size,
      contentType: included.contentType,
      source: included.source,
    });
  }

  const uniqueBlobSize = [...blobObjects.values()].reduce(
    (sum, item) => sum + item.size,
    0,
  );

  task = {
    ...task,
    stats: {
      ...task.stats,
      includedFileCount: includedFiles.length,
      includedSizeBytes: includedSize,
      excludedFileCount: [...excluded.values()].reduce((sum, item) => sum + item.fileCount, 0),
      excludedSizeBytes: excludedSize,
      uniqueBlobCount: blobObjects.size,
      uniqueBlobSizeBytes: uniqueBlobSize,
      excludedFileTypes: [...excluded.values()].sort(
        (a, b) =>
          b.totalSizeBytes - a.totalSizeBytes ||
          a.fileType.localeCompare(b.fileType),
      ),
    },
  };

  return {
    task,
    includedFiles,
    coreFiles,
    blobObjects,
    missingScan,
  };
}

async function scanOneFile(
  localTaskId: string,
  source: SourceFile,
): Promise<ScanFileResult> {
  assertRuntimeActive(localTaskId);

  const classification = classifyArchivePath(source.path);

  if (!classification.included) {
    return {
      kind: "excluded",
      source,
      fileType: classification.fileType,
    };
  }

  const bytes = await source.bytes();
  const sha256 = await sha256Bytes(bytes);
  const included: IncludedFile = {
    path: source.path,
    pathSortKey: source.path.toLowerCase(),
    role: classification.role,
    storageKind: classification.storageKind,
    sha256,
    crc32: crc32(bytes),
    size: source.size,
    mtimeMs: source.mtimeMs,
    contentType: source.contentType,
    packEntryPath: classification.packEntryPath,
    source,
    cachedBytes: classification.storageKind === "core_pack" ? bytes : undefined,
  };

  return {
    kind: "included",
    source,
    included,
  };
}

async function buildCorePack(
  initialTask: BrowserUploadTaskSnapshot,
  coreFiles: IncludedFile[],
): Promise<{ task: BrowserUploadTaskSnapshot; corePack: CorePackObject }> {
  let task = setPhase(initialTask, "building_core_pack", 0, null);
  task = emitTask(task, true);
  const zipEntries: Record<string, Uint8Array> = {};
  let rawSize = 0;
  let processed = 0;

  for (const file of coreFiles) {
    assertRuntimeActive(task.localTaskId);
    zipEntries[file.packEntryPath ?? file.path] =
      file.cachedBytes ?? (await file.source.bytes());
    rawSize += file.size;
    processed += 1;
    task = setPhase(
      task,
      "building_core_pack",
      (processed / Math.max(coreFiles.length, 1)) * 0.6,
      file.path,
    );
    task = emitTask(task);
  }

  // fflate writes local DOS time into every ZIP header. The manifest keeps
  // original file times, so the internal pack can have a stable content ID.
  const bytes = zipSync(zipEntries, { level: 1, mtime: new Date(1980, 0, 1) });
  task = setPhase(task, "building_core_pack", 0.9, null);
  task = emitTask(task, true);
  const sha256 = await sha256Bytes(bytes);
  task = setPhase(task, "building_core_pack", 1, null);

  return {
    task,
    corePack: {
      sha256,
      bytes,
      uncompressedSize: rawSize,
      fileCount: coreFiles.length,
    },
  };
}

async function buildManifest(
  source: PreparedArchiveSource,
  metadata: ArchiveCommitMetadata,
): Promise<{
  manifestJson: string;
  manifestSha256: string;
}> {
  const sourceManifest = buildSourceManifest(source);
  const manifest: ArchiveManifest = {
    schema: sourceManifest.schema,
    game: {
      originalTitle: metadata.game.originalTitle,
      chineseTitle: metadata.game.chineseTitle,
      language: metadata.game.language,
      isOriginal: metadata.game.isOriginal,
      isTranslation: metadata.game.isTranslation,
    },
    archiveVersion: {
      sourceName: metadata.archiveVersion.sourceName,
      sourceUrl: metadata.archiveVersion.sourceUrl,
      createdAt: new Date().toISOString(),
      ...sourceManifest.archiveVersion,
    },
    corePacks: sourceManifest.corePacks,
    files: sourceManifest.files,
    ...(sourceManifest.extras?.length ? { extras: sourceManifest.extras } : {}),
  };
  const manifestJson = JSON.stringify(manifest);

  return {
    manifestJson,
    manifestSha256: await sha256Text(manifestJson),
  };
}

function buildSourceManifest(
  source: PreparedArchiveSource,
): ArchiveSourceManifest {
  const manifest: ArchiveSourceManifest = {
    schema: "viprpg-archive.manifest.v1",
    archiveVersion: {
      filePolicyVersion: FILE_POLICY_VERSION,
      packerVersion: PACKER_VERSION,
      sourceType: `browser_${source.sourceKind}`,
      ...(source.gameRoot ? { gameRoot: source.gameRoot } : {}),
      sourceFileCount: source.stats.sourceFileCount,
      sourceSize: source.stats.sourceSizeBytes,
      includedFileCount: source.stats.includedFileCount,
      includedSize: source.stats.includedSizeBytes,
      excludedFileCount: source.stats.excludedFileCount,
      excludedSize: source.stats.excludedSizeBytes,
      resourceCleanup: source.stats.resourceCleanup,
      ...(source.stats.sharedPlayer ? { sharedPlayer: source.stats.sharedPlayer } : {}),
      ...(source.easyRpg ? { easyRpg: source.easyRpg } : {}),
    },
    corePacks: [
      {
        id: "core-main",
        sha256: source.corePack.sha256,
        size: source.corePack.size,
        uncompressedSize: source.corePack.uncompressedSize,
        fileCount: source.corePack.fileCount,
        format: "zip",
        compression: "deflate-low",
      },
    ],
    files: source.files,
    ...(source.extras?.length ? { extras: source.extras } : {}),
  };
  includeSelectedSaves(manifest);
  return manifest;
}

function toManifestFiles(includedFiles: IncludedFile[]): ArchiveManifestFile[] {
  return includedFiles.map((file) => ({
    path: file.path,
    pathSortKey: file.pathSortKey,
    role: file.role,
    sha256: file.sha256,
    crc32: file.crc32,
    size: file.size,
    mtimeMs: file.mtimeMs,
    storage:
      file.storageKind === "blob"
        ? { kind: "blob", blobSha256: file.sha256 }
        : {
            kind: "core_pack",
            packId: "core-main",
            entry: file.packEntryPath ?? file.path,
          },
  }));
}

async function createImportJob(
  initialTask: BrowserUploadTaskSnapshot,
): Promise<BrowserUploadTaskSnapshot> {
  let task = setPhase(initialTask, "creating_import_job", 0, null);
  task = emitTask(task, true);
  // Retrying a lost creation response could allocate a second import job.
  const response = await postJson<{
    ok: true;
    importJob: { id: number };
  }>("/api/imports", {
    sourceName: task.sourceName,
    sourceSizeBytes: task.stats.sourceSizeBytes,
    fileCount: task.stats.includedFileCount,
    excludedFileCount: task.stats.excludedFileCount,
    excludedSizeBytes: task.stats.excludedSizeBytes,
    filePolicyVersion: FILE_POLICY_VERSION,
    targetWorkId: task.targetWorkId,
  });

  return {
    ...setPhase(task, "creating_import_job", 1, null),
    serverImportJobId: response.importJob.id,
  };
}

async function preflightObjects(
  initialTask: BrowserUploadTaskSnapshot,
  blobs: Array<{
    sha256: string;
    sizeBytes: number;
  }>,
  corePacks: Array<{
    sha256: string;
    sizeBytes: number;
  }>,
): Promise<{
  task: BrowserUploadTaskSnapshot;
  missingBlobs: Set<string>;
  missingCorePacks: Set<string>;
}> {
  let task = setPhase(initialTask, "preflighting", 0, null);
  task = emitTask(task, true);

  if (!task.serverImportJobId) {
    throw new UiFeedbackError("upload.worker.missingPreflight");
  }

  const response = await jsonFetch<{
    ok: true;
    blobs: {
      missing: string[];
      missingCount: number;
      missingSizeBytes: number;
    };
    corePacks: {
      missing: string[];
      missingCount: number;
      missingSizeBytes: number;
    };
  }>(`/api/imports/${task.serverImportJobId}/preflight`, {
    method: "POST",
    body: JSON.stringify({
      blobs,
      corePacks,
    }),
  });
  const missingBlobs = new Set(response.blobs.missing);
  const missingCorePacks = new Set(response.corePacks.missing);

  task = setPhase(task, "preflighting", 1, null);
  task = emitTask(task, true);

  return {
    task,
    missingBlobs,
    missingCorePacks,
  };
}

async function uploadMissingObjects(input: {
  task: BrowserUploadTaskSnapshot;
  signal: AbortSignal;
  blobObjects: Map<string, BlobObject>;
  corePack: CorePackObject;
  missingBlobs: Set<string>;
  missingCorePacks: Set<string>;
}): Promise<BrowserUploadTaskSnapshot> {
  if (!input.task.serverImportJobId) throw new UiFeedbackError("upload.worker.missingImport");
  const importJobId = input.task.serverImportJobId;
  let task = setPhase(input.task, "uploading_source", 0, null);
  let uploadedBytes = 0;
  let uploadedObjects = 0;
  const totalBytes =
    [...input.missingBlobs].reduce(
      (sum, sha256) => sum + (input.blobObjects.get(sha256)?.size ?? 0),
      0,
    ) +
    (input.missingCorePacks.has(input.corePack.sha256)
      ? input.corePack.bytes.byteLength
      : 0);
  const totalObjects =
    input.missingBlobs.size +
    (input.missingCorePacks.has(input.corePack.sha256) ? 1 : 0);

  task = emitTask(task, true);

  if (input.missingCorePacks.has(input.corePack.sha256)) {
    assertRuntimeActive(task.localTaskId);
    const pack = input.corePack;
    await putUploadObject(`/api/core-packs/${pack.sha256}`, importJobId, asArrayBufferView(pack.bytes), {
      "content-type": "application/zip",
      "x-core-pack-file-count": String(pack.fileCount),
      "x-core-pack-uncompressed-size": String(pack.uncompressedSize),
    }, input.signal);
    uploadedBytes += input.corePack.bytes.byteLength;
    uploadedObjects += 1;
    task = updateUploadProgress(
      task,
      uploadedBytes,
      totalBytes,
      uploadedObjects,
      totalObjects,
      "引擎公共文件",
    );
    task = emitTask(task, true);
  }

  const missingBlobObjects = [...input.missingBlobs]
    .map((sha256) => input.blobObjects.get(sha256))
    .filter((item): item is BlobObject => Boolean(item))
    .sort((a, b) => b.size - a.size);

  await runWithConcurrency(
    missingBlobObjects,
    resolveUploadConcurrency(),
    async (blob) => {
      assertRuntimeActive(task.localTaskId);
      input.signal.throwIfAborted();
      await putUploadObject(`/api/blobs/${blob.sha256}`, importJobId, asArrayBufferView(await blob.source.bytes()),
        { "content-type": blob.contentType }, input.signal);
      uploadedBytes += blob.size;
      uploadedObjects += 1;
      task = updateUploadProgress(
        task,
        uploadedBytes,
        totalBytes,
        uploadedObjects,
        totalObjects,
        blob.source.path,
      );
      emitTask(task);
    },
  );

  task = setPhase(task, "verifying_source", 0, null);
  return emitTask(task, true);
}

async function commitTask(
  importJobId: number,
  manifestSha256: string,
  manifestJson: string,
  metadata: ArchiveCommitMetadata,
  excludedFileTypes: ExcludedFileTypeSummary[],
): Promise<UploadTaskCommitResult> {
  const body = JSON.stringify({
    manifestSha256,
    manifestJson,
    metadata,
    excludedFileTypes,
  });

  let response: Response;
  try {
    response = await requestResponse(`/api/imports/${importJobId}/commit`, {
      method: "POST",
      body,
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
    });
  } catch (error) {
    const completed = await waitForCompletedImportResult(importJobId);
    if (completed) return completed;
    if (error instanceof ApiResponseError && error.code === "network_error") {
      throw new UiFeedbackError("core.form.network");
    }
    throw error;
  }
  const payload = (await readJsonResponse(response, undefined, true).catch(() => null)) as
    | { ok: true; result: UploadTaskCommitResult }
    | (ApiResponsePayload & { ok: false })
    | null;
  if (response.ok && payload?.ok) return payload.result;
  const completed = await waitForCompletedImportResult(importJobId);
  if (completed) return completed;
  const failure: ApiResponsePayload = payload && !payload.ok ? payload : {};
  const failed = apiResponseError(response.status, failure);
  if (isMessageKey(failure.messageKey) || (typeof failure.detail === "string" && failure.detail.trim())) throw failed;
  if (response.status === 401) throw new UiFeedbackError("core.request.session");
  if (response.status === 403) throw new UiFeedbackError("core.request.forbidden");
  if (typeof failure.error === "string" && failure.error.trim()) throw failed;
  throw new UiFeedbackError("upload.worker.commitFailed", { status: response.status });
}

async function waitForCompletedImportResult(
  importJobId: number,
): Promise<UploadTaskCommitResult | null> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const state = await readOwnedImportJobState(importJobId).catch(() => null);
    if (state?.status === "completed") return state.result;
    if (state?.status !== "committing") return null;
    if (attempt < 5) await sleep(250 * 2 ** Math.min(attempt, 3));
  }
  return null;
}

async function readOwnedImportJobState(
  importJobId: number,
): Promise<OwnedImportJobState | null> {
  const response = await requestResponse(`/api/imports/${importJobId}`, {
    credentials: "same-origin",
  });
  if (!response.ok) return null;
  const payload = (await readJsonResponse(response).catch(() => null)) as {
    ok: true;
    importJob: {
      status: string;
      result: UploadTaskCommitResult | null;
    };
  } | null;
  return payload?.ok ? payload.importJob : null;
}

async function requestTerminalTransition(
  importJobId: number,
  action: "cancel" | "fail",
  body: { message: string; stage: string } | undefined,
  expectedStatus: "canceled" | "failed",
): Promise<OwnedImportJobState | null> {
  const response = await requestResponse(`/api/imports/${importJobId}/${action}`, {
    method: "POST",
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (response?.ok) {
    return (
      (await readOwnedImportJobState(importJobId).catch(() => null)) ?? {
        status: expectedStatus,
        result: null,
      }
    );
  }
  return readOwnedImportJobState(importJobId).catch(() => null);
}

function isTerminalImportJobStatus(status: string): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "canceled" ||
    status === "expired"
  );
}

async function markSourceReady(
  importJobId: number | null,
  source: PreparedArchiveSource,
): Promise<void> {
  if (!importJobId) throw new UiFeedbackError("upload.worker.missingImport");
  await jsonFetch(`/api/imports/${importJobId}/source-ready`, {
    method: "POST",
    body: JSON.stringify(buildSourceManifest(source)),
  });
}

async function markMetadataReady(importJobId: number): Promise<void> {
  await jsonFetch(`/api/imports/${importJobId}/metadata-ready`, {
    method: "POST",
  });
}

async function saveRuntimeDraft(runtime: UploadRuntime): Promise<void> {
  const { task, preparedSource } = runtime;
  if (!task.serverImportJobId || !preparedSource) return;
  const draft: UploadRecoveryDraft = {
    key: draftKey(task.accountId, task.serverImportJobId),
    accountId: task.accountId,
    localTaskId: task.localTaskId,
    serverImportJobId: task.serverImportJobId,
    targetWorkId: task.targetWorkId,
    preparedSource,
    selectedExtras: task.extras,
    formDraft: runtime.formDraft,
    metadata: runtime.metadata,
    metadataBlobs: runtime.metadataBlobs,
    metadataConfirmed: task.metadataConfirmed,
    createdAt: task.createdAt,
    updatedAt: new Date().toISOString(),
  };
  await putUploadDraft(draft);
  postMessage({ type: "draft_saved", draft } satisfies UploadWorkerOutput);
}

async function removeRuntimeDraft(runtime: UploadRuntime): Promise<boolean> {
  const jobId = runtime.task.serverImportJobId;
  if (!jobId) return true;
  try {
    await deleteUploadDraft(runtime.task.accountId, jobId);
    return true;
  } catch {
    return false;
  }
}

async function settleRuntime(
  runtime: UploadRuntime,
  task: BrowserUploadTaskSnapshot,
): Promise<void> {
  if (runtime.settled) return;
  runtime.settled = true;
  runtime.transfers.abort();
  runtime.task = emitTask({ ...task, commitStarted: false }, true);
  const draftRemoved = await removeRuntimeDraft(runtime);
  postMessage({
    type: "settled",
    task: runtime.task,
    draftRemoved,
  } satisfies UploadWorkerOutput);
}

async function waitForCancellation(runtime: UploadRuntime): Promise<void> {
  const attempt = runtime.cancelAttempt;
  if (attempt && (await attempt)) throw new RuntimeSettledError();
  if (runtime.settled) throw new RuntimeSettledError();
}

function runtimeFor(localTaskId: string): UploadRuntime | null {
  return currentRuntime?.task.localTaskId === localTaskId
    ? currentRuntime
    : null;
}

function isTerminal(status: BrowserUploadTaskSnapshot["status"]): boolean {
  return status === "completed" || status === "failed" || status === "canceled";
}

async function putUploadObject(
  path: string,
  importJobId: number,
  body: ArrayBuffer | Uint8Array<ArrayBuffer>,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  const url = `${path}?import_job_id=${importJobId}`;
  // Only content-addressed PUTs can be replayed with the same bytes.
  await retry(() => requestJson(url, { method: "PUT", credentials: "same-origin", headers, body, signal }), signal);
}

async function uploadMetadataBlobs(
  blobs: MetadataBlobUpload[],
  importJobId: number,
  signal: AbortSignal,
  sourceBlobSha256s: ReadonlySet<string>,
  faceSheetHashes: ReadonlySet<string>,
): Promise<void> {
  for (const blob of blobs) {
    signal.throwIfAborted();
    const isFaceSheet = faceSheetHashes.has(blob.sha256);
    if (sourceBlobSha256s.has(blob.sha256) && !isFaceSheet) continue;
    await putUploadObject(`/api/blobs/${blob.sha256}`, importJobId, await blob.file.arrayBuffer(), {
      "content-type": blob.contentType,
      ...(isFaceSheet ? { "x-character-face-sheet": "1" } : {}),
    }, signal);
  }
}

function createInitialTask(input: {
  accountId: number;
  localTaskId: string;
  sourceKind: UploadSourceKind;
  sourceName: string;
  targetWorkId: number | null;
  now: string;
}): BrowserUploadTaskSnapshot {
  return {
    accountId: input.accountId,
    localTaskId: input.localTaskId,
    serverImportJobId: null,
    targetWorkId: input.targetWorkId,
    status: "running",
    phase: "enumerating",
    sourceKind: input.sourceKind,
    sourceName: input.sourceName,
    sourceReady: false,
    metadataConfirmed: false,
    commitStarted: false,
    createdAt: input.now,
    progress: {
      percent: 0,
      currentPath: null,
    },
    stats: emptyStats(),
    error: null, errorMessage: null,
    result: null,
  };
}

function emptyStats(): UploadTaskStats {
  return {
    sourceFileCount: 0,
    sourceSizeBytes: 0,
    includedFileCount: 0,
    includedSizeBytes: 0,
    excludedFileCount: 0,
    excludedSizeBytes: 0,
    uniqueBlobCount: 0,
    uniqueBlobSizeBytes: 0,
    corePackFileCount: 0,
    corePackRawSizeBytes: 0,
    corePackZipSizeBytes: 0,
    estimatedR2GetCount: 0,
    excludedFileTypes: [],
    resourceCleanup: null,
    restoredRtpFiles: [],
  };
}

function updateHashProgress(
  task: BrowserUploadTaskSnapshot,
  input: {
    processedBytes: number;
    currentPath: string;
    includedFileCount: number;
    includedSizeBytes: number;
    excludedFileCount: number;
    excludedSizeBytes: number;
    excludedFileTypes: ExcludedFileTypeSummary[];
  },
): BrowserUploadTaskSnapshot {
  const byteRatio =
    input.processedBytes / Math.max(task.stats.sourceSizeBytes, 1);
  const processedFiles = input.includedFileCount + input.excludedFileCount;
  const fileRatio = processedFiles / Math.max(task.stats.sourceFileCount, 1);
  const ratio = weightedRatio(byteRatio, fileRatio, 0.8);
  return {
    ...setPhase(task, "hashing", ratio, input.currentPath),
    stats: {
      ...task.stats,
      includedFileCount: input.includedFileCount,
      includedSizeBytes: input.includedSizeBytes,
      excludedFileCount: input.excludedFileCount,
      excludedSizeBytes: input.excludedSizeBytes,
      excludedFileTypes: input.excludedFileTypes,
    },
  };
}

function updateUploadProgress(
  task: BrowserUploadTaskSnapshot,
  uploadedBytes: number,
  totalBytes: number,
  uploadedObjects: number,
  totalObjects: number,
  currentPath: string,
): BrowserUploadTaskSnapshot {
  const byteRatio = totalBytes > 0 ? uploadedBytes / totalBytes : 1;
  const objectRatio = totalObjects > 0 ? uploadedObjects / totalObjects : 1;
  return setPhase(
    task,
    "uploading_source",
    weightedRatio(byteRatio, objectRatio, 0.7),
    currentPath,
  );
}

function weightedRatio(
  primaryRatio: number,
  secondaryRatio: number,
  primaryWeight: number,
): number {
  const clampedWeight = Math.max(0, Math.min(1, primaryWeight));
  return (
    Math.max(0, Math.min(1, primaryRatio)) * clampedWeight +
    Math.max(0, Math.min(1, secondaryRatio)) * (1 - clampedWeight)
  );
}

function setPhase(
  task: BrowserUploadTaskSnapshot,
  phase: UploadTaskPhase,
  ratio: number,
  currentPath: string | null,
): BrowserUploadTaskSnapshot {
  const stage = stageWeights[phase];
  return {
    ...task,
    status: "running",
    phase,
    progress: {
      ...task.progress,
      percent: Math.min(
        100,
        stage.base + Math.max(0, Math.min(1, ratio)) * stage.weight,
      ),
      currentPath,
    },
  };
}

function emitTask(
  task: BrowserUploadTaskSnapshot,
  force = false,
): BrowserUploadTaskSnapshot {
  const runtime = runtimeFor(task.localTaskId);
  if (runtime) {
    if (runtime.settled && !isTerminal(task.status)) return runtime.task;
    // File-processing snapshots may predate a metadata confirmation or revocation.
    task = {
      ...task,
      metadataConfirmed: runtime.metadata !== null &&
        task.status !== "failed" && task.status !== "canceled",
    };
    runtime.task = task;
  }
  const now = Date.now();

  if (!force && now - lastEmitAt < 250) {
    return task;
  }

  lastEmitAt = now;
  postMessage({
    type: "task",
    task,
  } satisfies UploadWorkerOutput);

  return task;
}

async function jsonFetch<T>(url: string, init: RequestInit): Promise<T> {
  const response = await retry(() =>
    requestResponse(url, {
      ...init,
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        ...init.headers,
      },
    }),
  );
  const payload = (await readJsonResponse(response)) as T & {
    ok?: boolean;
    error?: string;
    detail?: string;
  };

  return payload;
}

async function retry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (error) {
      if (attempt >= 3 || !(error instanceof ApiResponseError) ||
          !(error.code === "network_error" || error.status === 408 || error.status === 429 || error.status >= 500)) {
        throw error;
      }
      await sleep(400 * 2 ** attempt);
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;

  async function runNext(): Promise<void> {
    while (index < items.length) {
      const item = items[index];
      index += 1;
      await worker(item);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () =>
      runNext(),
    ),
  );
}

async function runWithByteBudget<T extends { size: number }, R>(
  items: T[],
  concurrency: number,
  maxActiveBytes: number,
  worker: (item: T) => Promise<R>,
  onResult: (result: R) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  let activeCount = 0;
  let activeBytes = 0;
  let completedCount = 0;
  let failed = false;

  await new Promise<void>((resolve, reject) => {
    const schedule = () => {
      if (failed) {
        return;
      }

      while (nextIndex < items.length && activeCount < concurrency) {
        const item = items[nextIndex];
        const itemBytes = Math.max(1, item.size);

        if (
          activeCount > 0 &&
          (itemBytes > maxActiveBytes ||
            activeBytes + itemBytes > maxActiveBytes)
        ) {
          break;
        }

        nextIndex += 1;
        activeCount += 1;
        activeBytes += itemBytes;

        void worker(item)
          .then(onResult)
          .then(() => {
            completedCount += 1;
          })
          .catch((error: unknown) => {
            failed = true;
            reject(error);
          })
          .finally(() => {
            activeCount -= 1;
            activeBytes -= itemBytes;

            if (failed) {
              return;
            }

            if (completedCount >= items.length) {
              resolve();
              return;
            }

            schedule();
          });
      }
    };

    if (items.length === 0) {
      resolve();
      return;
    }

    schedule();
  });
}

function resolveHashConcurrency(): number {
  const hardwareConcurrency =
    typeof navigator.hardwareConcurrency === "number"
      ? navigator.hardwareConcurrency
      : minHashConcurrency / hashConcurrencyPerHardwareThread;

  return Math.max(
    1,
    Math.min(
      maxHashConcurrency,
      Math.max(
        minHashConcurrency,
        Math.ceil(hardwareConcurrency * hashConcurrencyPerHardwareThread),
      ),
    ),
  );
}

function resolveUploadConcurrency(): number {
  const hardwareConcurrency =
    typeof navigator.hardwareConcurrency === "number"
      ? navigator.hardwareConcurrency
      : minUploadConcurrency / uploadConcurrencyPerHardwareThread;

  return Math.max(
    1,
    Math.min(
      maxUploadConcurrency,
      Math.max(
        minUploadConcurrency,
        Math.ceil(hardwareConcurrency * uploadConcurrencyPerHardwareThread),
      ),
    ),
  );
}

function assertRuntimeActive(localTaskId: string): void {
  const runtime = runtimeFor(localTaskId);
  if (!runtime || runtime.settled) throw new RuntimeSettledError();
}

class RuntimeSettledError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  return sha256Hex(asArrayBufferView(bytes));
}

function asArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }

  const copy = new Uint8Array(bytes.byteLength);

  copy.set(bytes);

  return copy;
}

async function sha256Text(value: string): Promise<string> {
  return sha256Bytes(new TextEncoder().encode(value));
}

function addExcluded(
  excluded: Map<string, ExcludedFileTypeSummary>,
  fileType: string,
  source: SourceFile,
): void {
  const existing = excluded.get(fileType);

  if (!existing) {
    excluded.set(fileType, {
      fileType,
      fileCount: 1,
      totalSizeBytes: source.size,
      examplePath: source.path,
    });
    return;
  }

  existing.fileCount += 1;
  existing.totalSizeBytes += source.size;

  if (source.path.localeCompare(existing.examplePath) < 0) {
    existing.examplePath = source.path;
  }
}
