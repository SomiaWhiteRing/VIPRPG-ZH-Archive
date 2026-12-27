import { storeVerifiedWebConfig } from "../storage/verified-web-config";
import { timelineStatement } from "@/app/.server/db/timeline";
import { constrainWorkVisibility, legacyWorkVisibilityInput, parseWorkVisibility, type WorkAudience } from "@/lib/work-visibility";
import { parseWorkGenre } from "@/app/.server/http/work-genre";
import { parseWorkReferenceDuration } from "@/app/.server/http/work-reference-duration";
import { normalizeWorkMedia, normalizeWorkTags, workMediaStatements, workTagStatements } from "@/app/.server/db/work-metadata";
import { normalizeSha256, sha256Hex } from "@/lib/sha256";
import {
  parseCharacterCreditSelection,
  prepareWorkCharacterStatements,
} from "@/app/.server/db/characters";
import { chunkArray } from "@/app/.server/db/chunks";
import { objectLookups, OBJECT_LOOKUP_BATCH } from "./archive-objects";
import {
  getWorkTranslators,
  parseCreatorSelection,
  prepareWorkStaffStatements,
} from "@/app/.server/db/creators";
import { getD1 } from "@/app/.server/db/d1";
import { auditedEntityBatch, workEditAuditSnapshot } from "@/app/.server/db/entity-audit";
import { type ImportJobRow, assertWorkCanReceiveArchive } from "@/app/.server/db/import-jobs";

import { getWorkForAdminEdit, normalizeExternalLinks } from "@/app/.server/db/game-library";
import { assertTranslationLanguageChangeAllowed } from "@/app/.server/db/relations";
import { normalizeHttpUrl } from "@/app/.server/http/safe-url";
import { parseWorkMoreInfo } from "@/app/.server/http/work-more-info";
import type { AppRuntime } from "@/app/.server/runtime";
import { getBlob, putManifest } from "@/app/.server/storage/archive-bucket";
import { inspectWorkImage, readValidatedImage } from "@/app/.server/storage/work-images";
import { readNewCharacterFaceSheets, registerUserCharacterFaceSheets } from "@/app/.server/storage/character-portraits";
import { type CorePackMetadata, validateCorePackMetadata, validateCorePackReferences } from "@/app/.server/storage/core-pack-validation";

import { FILE_POLICY_VERSION, PACKER_VERSION } from "@/lib/archive/file-policy";
import { PartyRoomScan } from "@/lib/archive/lcf-reference-scan";
import { ResourceReferenceScan, validateResourceCleanupReport } from "@/lib/archive/resource-cleanup";
import { gameRelativePath } from "@/lib/archive/manifest";
import { includeSelectedSaves, remainingExcludedTypes } from "@/lib/archive/bundled-saves";
import { isSharedPlayerPath } from "@/lib/archive/shared-player";
import { assertSharedPlayerObject, getSharedArchivePlayer } from "@/app/.server/resources/archive-player";
import type {
  ArchiveCommitMetadata,
  ArchiveManifest,
  ArchiveSourceManifest,
  ExcludedFileTypeSummary,
} from "@/lib/archive/manifest";
import { shouldSkipWebPlayLocalWrite } from "@/lib/archive/web-play-local-policy";
import { creatorSelectionKey } from "@/lib/creator-names";
import { hasPermission } from "@/lib/authz/permissions";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { HttpError } from "@/lib/http";
import { isArchiveEngineFamily, isLanguageCode } from "@/lib/labels";
import { applyPartyReview, detectEasyRpgConfig, isEasyRpgDetectionFile, parseEasyRpgConfig } from "@/lib/archive/easyrpg-config";
import {
  ORIGINAL_RELEASE_DATE_FORMAT_ERROR,
  parseOriginalReleaseDate,
} from "@/lib/original-release-date";

export type CommitArchiveImportInput = {
  job: ImportJobRow;
  user: ArchiveUser;
  manifestSha256: string;
  manifestJson: string;
  metadata: ArchiveCommitMetadata;
  excludedFileTypes: ExcludedFileTypeSummary[];
};

export type CommitArchiveImportResult = {
  translators: import("@/lib/creator-names").ConfirmedCreatorSelection[];
  workId: number;
  archiveVersionId: number;
  manifestSha256: string;
  fileCount: number;
  uniqueBlobCount: number;
  corePackCount: number;
};

type BlobMetadata = {
  sha256: string;
  sizeBytes: number;
};

type ArchiveObjectLedger = {
  blobs: Map<string, BlobMetadata>;
  corePacks: Map<string, CorePackMetadata>;
};

type ArchiveVersionLookupRow = {
  id: number;
  status: string;
  uploader_id: number | null;
  purged_at: string | null;
};

export async function commitArchiveImport(
  runtime: AppRuntime,
  input: CommitArchiveImportInput,
): Promise<CommitArchiveImportResult> {
  const job = input.job;
  if (job.status !== "committing") {
    throw new HttpError(409, "导入任务尚未进入提交阶段", undefined, "upload.error.notCommitting");
  }

  if (
    typeof input.manifestSha256 !== "string" ||
    typeof input.manifestJson !== "string"
  ) {
    throw new HttpError(400, "Manifest payload is invalid", undefined, "upload.error.manifestInput");
  }

  if (!/^[a-f0-9]{64}$/i.test(input.manifestSha256)) {
    throw new HttpError(400, "Manifest SHA-256 is invalid", undefined, "upload.error.manifestHashFormat");
  }
  let manifestSha256 = input.manifestSha256.toLowerCase();
  let manifestJson = input.manifestJson;
  const actualManifestSha256 = await sha256Hex(
    new TextEncoder().encode(manifestJson).buffer,
  );

  if (actualManifestSha256 !== manifestSha256) {
    throw new HttpError(400, "Manifest SHA-256 mismatch", undefined, "upload.error.manifestHashMismatch");
  }

  const manifest = parseManifestJson(manifestJson);
  let metadata: ParsedArchiveCommitMetadata;
  try {
    metadata = normalizeMetadata(input.metadata);
    try {
      validateManifest(manifest, metadata);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        400,
        error instanceof Error
          ? error.message
          : "Manifest or metadata is invalid",
        undefined,
        error instanceof Error ? undefined : "upload.error.metadataFields",
      );
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(
      400,
      error instanceof Error
        ? error.message
        : "Manifest or metadata is invalid",
      undefined,
      error instanceof Error ? undefined : "upload.error.metadataFields",
    );
  }

  if (metadata.admin && !hasPermission(input.user, "work.distribution.update_any")) {
    throw new HttpError(403, "没有编辑作品归档内容/外链的权限", undefined, "upload.error.editArchivePermission");
  }
  const sourceManifest = sourceManifestFromArchive(manifest);
  await verifySharedPlayerAvailability(runtime, sourceManifest, false);
  const sourceManifestSha256 =
    await archiveSourceManifestSha256(sourceManifest);
  if (
    !job.source_manifest_sha256 ||
    job.source_manifest_sha256 !== sourceManifestSha256
  ) {
    throw new HttpError(409, "游戏文件尚未完成服务端校验，请重新上传", undefined, "upload.error.sourceUnverified");
  }

  const blobHashes = unique(
    [...manifest.files, ...(manifest.extras ?? [])]
      .flatMap((file) => file.storage.kind === "blob" ? [file.storage.blobSha256] : []),
  );
  const metadataBlobHashes = metadataImageBlobHashes(metadata);
  const allBlobHashes = unique([...blobHashes, ...metadataBlobHashes]);
  const corePackHashes = manifest.corePacks.map((corePack) => corePack.sha256);
  const objectLedger = await loadArchiveObjectLedger(
    runtime,
    allBlobHashes,
    corePackHashes,
  );
  const missingBlobs = allBlobHashes.filter(
    (sha256) => !objectLedger.blobs.has(sha256),
  );
  const missingCorePacks = corePackHashes.filter(
    (sha256) => !objectLedger.corePacks.has(sha256),
  );

  if (missingBlobs.length > 0 || missingCorePacks.length > 0) {
    throw new HttpError(
      409,
      `Commit blocked by missing objects: ${missingBlobs.length} blobs, ${missingCorePacks.length} core packs`,
      undefined,
      "upload.error.missingArchiveObjects",
      { blobs: missingBlobs.length, corePacks: missingCorePacks.length },
    );
  }

  validateBlobReferences(manifest, objectLedger.blobs);
  const faceSheetHashes = (metadata.characters ?? []).flatMap((credit) => [
    ...credit.faceSheetBlobSha256s,
    ...(credit.portrait ? [credit.portrait.blobSha256] : []),
  ]);
  const newSheets = await readNewCharacterFaceSheets(runtime, unique(faceSheetHashes), inspectWorkImage);
  const checkedImages = new Set(newSheets.map((sheet) => sheet.sha256));
  const unverifiedMetadataImages = metadataBlobHashes.filter((hash) => !checkedImages.has(hash));
  if (unverifiedMetadataImages.length > 0) {
    const existingMedia = await getD1(runtime)
      .prepare(
        `SELECT blob_sha256 FROM media_assets WHERE blob_sha256 IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(unverifiedMetadataImages))
      .all<{ blob_sha256: string }>();
    for (const row of existingMedia.results ?? []) checkedImages.add(row.blob_sha256);
  }
  for (const hash of metadataBlobHashes) {
    if (!checkedImages.has(hash)) await readValidatedImage(runtime, hash);
  }
  await registerUserCharacterFaceSheets(runtime, newSheets, input.user.id);
  validateCorePackMetadata(manifest, objectLedger.corePacks);
  const workId = await resolveTargetWork(
    runtime,
    metadata,
    input.user,
    job.work_id,
    job.id,
  );
  if (metadata.target.mode === "update") {
    const preserved = await getD1(runtime)
      .prepare(`SELECT extra_json FROM works WHERE id=? LIMIT 1`)
      .bind(workId)
      .first<{
        extra_json: string;
      }>();
    if (preserved) {
      metadata = {
        ...metadata,
        game: {
          ...metadata.game,
          extra: {
            ...parseJsonObject(preserved.extra_json),
            ...metadata.game.extra,
          },
        },
      };
    }
  }
  // Preserve the verified source digest from older clients and normalize their published manifest.
  const promotedSaves = includeSelectedSaves(manifest);
  if (
    promotedSaves.length ||
    manifest.game.originalTitle !== metadata.game.originalTitle ||
    manifest.game.chineseTitle !== metadata.game.chineseTitle ||
    manifest.game.language !== metadata.game.language ||
    manifest.game.isOriginal !== metadata.game.isOriginal ||
    manifest.game.isTranslation !== metadata.game.isTranslation
  ) {
    manifest.game.originalTitle = metadata.game.originalTitle;
    manifest.game.chineseTitle = metadata.game.chineseTitle;
    manifest.game.language = metadata.game.language;
    manifest.game.isOriginal = metadata.game.isOriginal;
    manifest.game.isTranslation = metadata.game.isTranslation;
    manifestJson = JSON.stringify(manifest);
    manifestSha256 = await sha256Hex(
      new TextEncoder().encode(manifestJson).buffer,
    );
    validateManifest(manifest, metadata);
  }
  const existingArchiveVersion = await findReusableDraftByManifest(
    runtime,
    workId,
    manifestSha256,
    input.user.id,
  );

  const archiveVersionId = existingArchiveVersion
    ? existingArchiveVersion.id
    : await insertArchiveVersion(runtime, {
        workId,
        manifest,
        metadata,
        manifestSha256,
        uniqueBlobSizeBytes: sumUniqueBlobBytes(manifest),
        corePackSizeBytes: manifest.corePacks.reduce(
          (sum, item) => sum + item.size,
          0,
        ),
        estimatedR2GetCount: corePackHashes.length + blobHashes.length,
        uploaderId: input.user.id,
      });
  const storedManifest = await putManifest(runtime, manifestSha256, manifestJson, {
    workId,
    archiveVersionId,
  });

  await storeVerifiedWebConfig(getD1(runtime), manifestSha256, storedManifest.version, manifest.archiveVersion.easyRpg);
  await writeArchiveObjectLinks(runtime, {
    archiveVersionId,
    blobHashes,
    corePacks: corePackHashes.map(
      (sha256) => objectLedger.corePacks.get(sha256)!,
    ),
  });
  await finalizeArchiveCommit(runtime, {
    importJobId: job.id,
    workId,
    archiveVersionId,
    manifest,
    metadata,
    missingBlobCount: missingBlobs.length,
    missingCorePackCount: missingCorePacks.length,
    excludedFileTypes: remainingExcludedTypes(input.excludedFileTypes, promotedSaves),
    user: input.user,
  });

  return {
    workId,
    archiveVersionId,
    manifestSha256,
    fileCount: manifest.files.length + (manifest.extras?.length ?? 0),
    uniqueBlobCount: blobHashes.length,
    corePackCount: corePackHashes.length,
    translators: await getWorkTranslators(runtime, workId),
  };
}

// A retry in a warm isolate resumes at unverified entries. This cache cannot
// bypass ZIP, CRC, digest, resource or manifest verification.
const partyReviews = new WeakMap<R2Bucket, Map<string, boolean>>();

export async function verifyArchiveSourceManifest(
  runtime: AppRuntime,
  manifest: ArchiveSourceManifest,
): Promise<string> {
  validateArchiveSourceManifest(manifest);
  await verifySharedPlayerAvailability(runtime, manifest);
  const blobHashes = unique(
    [...manifest.files, ...(manifest.extras ?? [])].flatMap((file) =>
      file.storage.kind === "blob"
        ? [file.storage.blobSha256]
        : [],
    ),
  );
  const corePackHashes = manifest.corePacks.map((corePack) => corePack.sha256);
  const objectLedger = await loadArchiveObjectLedger(
    runtime,
    blobHashes,
    corePackHashes,
  );
  const missingBlobs = blobHashes.filter(
    (sha256) => !objectLedger.blobs.has(sha256),
  );
  const missingCorePacks = corePackHashes.filter(
    (sha256) => !objectLedger.corePacks.has(sha256),
  );
  if (missingBlobs.length > 0 || missingCorePacks.length > 0) {
    throw new HttpError(
      409,
      `文件上传尚未完成：缺少 ${missingBlobs.length} 个文件对象和 ${missingCorePacks.length} 个公共文件包`,
      undefined,
      "upload.error.missingArchiveObjects",
      { blobs: missingBlobs.length, corePacks: missingCorePacks.length },
    );
  }

  validateBlobReferences(manifest, objectLedger.blobs);
  const cleanup = manifest.archiveVersion.resourceCleanup;
  const scan = cleanup?.excluded.length
    ? new ResourceReferenceScan([...manifest.files, ...cleanup.excluded], (manifest.archiveVersion.easyRpg?.patches.maniac ?? 0) > 0)
    : null;
  const detectionBytes = new Map<string, Uint8Array>();
  let reviews = partyReviews.get(runtime.bucket);
  if (!reviews) partyReviews.set(runtime.bucket, reviews = new Map());
  const partyRoom = manifest.archiveVersion.easyRpg ? new PartyRoomScan(reviews) : null;
  // The browser packer puts the database and maps in the verified core pack.
  // A blob in their place would bypass the entry observer entirely.
  if (partyRoom && manifest.archiveVersion.sourceType !== "preindexed_manifest" &&
      manifest.files.some(file => file.storage.kind !== "core_pack" && partyRoom.needsEntry(file.path))) {
    throw new HttpError(400, "联机检测文件不在核心包中", undefined, "upload.error.engineConfigReview");
  }
  await validateCorePackReferences(runtime, manifest, objectLedger.corePacks,
    scan || manifest.archiveVersion.easyRpg ? (path, bytes, sha256) => {
      const observed = scan?.consume(path, bytes);
      // Verify declared capabilities independently of browser-side inference.
      partyRoom?.consume(path, bytes, sha256, observed);
      if (manifest.archiveVersion.easyRpg && isEasyRpgDetectionFile(path)) detectionBytes.set(path.toLowerCase(), bytes);
    } : undefined);
  if (manifest.archiveVersion.easyRpg && partyRoom) {
    let easyIni: Uint8Array | null | undefined = manifest.files.some(file => file.path.toLowerCase() === "easyrpg.ini")
      ? undefined : null;
    const detected = await detectEasyRpgConfig([...manifest.files, ...(cleanup?.excluded ?? [])].map(file => ({
      path: file.path, size: file.size,
      bytes: async () => {
        const archived = manifest.files.find(entry => entry.path === file.path);
        if (!archived) throw new HttpError(400, `引擎检测文件不能被素材清理移除：${file.path}`, undefined, "upload.error.engineFileExcluded", { path: file.path });
        if (archived.storage.kind === "core_pack") {
          const bytes = detectionBytes.get(file.path.toLowerCase());
          if (!bytes) throw new HttpError(400, `引擎检测文件缺失：${file.path}`, undefined, "upload.error.engineFileMissing", { path: file.path });
          if (file.path.toLowerCase() === "easyrpg.ini") easyIni = bytes;
          return bytes;
        }
        const object = await getBlob(runtime, file.sha256);
        if (!object || object.size !== file.size) throw new HttpError(400, `引擎检测文件缺失：${file.path}`, undefined, "upload.error.engineFileMissing", { path: file.path });
        const storedSha = object.checksums?.sha256
          ? Array.from(new Uint8Array(object.checksums.sha256), (byte) => byte.toString(16).padStart(2, "0")).join("")
          : null;
        if (storedSha !== null && storedSha !== file.sha256) throw new HttpError(400, `引擎检测文件校验失败：${file.path}`, undefined, "upload.error.engineFileInvalid", { path: file.path });
        const bytes = new Uint8Array(await object.arrayBuffer());
        if (storedSha === null && await sha256Hex(bytes.buffer) !== file.sha256) throw new HttpError(400, `引擎检测文件校验失败：${file.path}`, undefined, "upload.error.engineFileInvalid", { path: file.path });
        if (file.path.toLowerCase() === "easyrpg.ini") {
          easyIni = bytes;
          scan?.consume(file.path, bytes);
        }
        return bytes;
      },
    })));
    // Never infer a capability the uploader omitted. A positive claim still
    // requires a verified command or an explicit INI declaration.
    if (manifest.archiveVersion.easyRpg.netplay && !applyPartyReview(detected, easyIni, partyRoom.result)) {
      throw new HttpError(409, "多人联机指令尚未完成复核", "party_review_pending", "upload.error.partyReviewPending");
    }
    if (stableJson(detected) !== stableJson(manifest.archiveVersion.easyRpg)) {
      throw new HttpError(400, "EasyRPG 运行配置未通过服务器复核，请重新选择原始游戏文件上传", undefined, "upload.error.engineConfigReview");
    }
  }
  if (scan && cleanup) {
    const allowed = new Set(scan.finish().excluded.map((file) => file.path));
    if (cleanup.excluded.some((file) => !allowed.has(file.path))) {
      throw new HttpError(400, "素材排除清单未通过服务器引用复核，请关闭素材清理后重新上传", undefined, "upload.error.resourceReview");
    }
  }
  return archiveSourceManifestSha256(manifest);
}

function sourceManifestFromArchive(
  manifest: ArchiveManifest,
): ArchiveSourceManifest {
  return {
    schema: manifest.schema,
    archiveVersion: {
      filePolicyVersion: manifest.archiveVersion.filePolicyVersion,
      packerVersion: manifest.archiveVersion.packerVersion,
      sourceType: manifest.archiveVersion.sourceType,
      ...(manifest.archiveVersion.gameRoot ? { gameRoot: manifest.archiveVersion.gameRoot } : {}),
      sourceFileCount: manifest.archiveVersion.sourceFileCount,
      sourceSize: manifest.archiveVersion.sourceSize,
      includedFileCount: manifest.archiveVersion.includedFileCount,
      includedSize: manifest.archiveVersion.includedSize,
      excludedFileCount: manifest.archiveVersion.excludedFileCount,
      excludedSize: manifest.archiveVersion.excludedSize,
      resourceCleanup: manifest.archiveVersion.resourceCleanup,
      ...(manifest.archiveVersion.sharedPlayer !== undefined ? { sharedPlayer: manifest.archiveVersion.sharedPlayer } : {}),
      ...(manifest.archiveVersion.easyRpg !== undefined ? { easyRpg: manifest.archiveVersion.easyRpg } : {}),
    },
    corePacks: manifest.corePacks,
    files: manifest.files,
    ...(manifest.extras?.length ? { extras: manifest.extras } : {}),
  };
}

async function archiveSourceManifestSha256(
  manifest: ArchiveSourceManifest,
): Promise<string> {
  return sha256Hex(new TextEncoder().encode(stableJson(manifest)).buffer);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (encoded === undefined)
      throw new Error("Source manifest is not JSON-safe");
    return encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

function validateBlobReferences(
  manifest: Pick<ArchiveManifest, "files" | "extras">,
  blobs: ReadonlyMap<string, BlobMetadata>,
): void {
  const expected = new Map<string, number>();
  for (const file of [...manifest.files, ...(manifest.extras ?? [])]) {
    if (file.storage.kind !== "blob") continue;
    const sha256 = file.storage.blobSha256;
    const previous = expected.get(sha256);
    if (previous !== undefined && previous !== file.size) {
      throw new HttpError(
        400,
        `Blob size is inconsistent across manifest files: ${sha256}`,
        undefined,
        "upload.error.manifestBlobSizeConflict",
        { hash: sha256 },
      );
    }
    expected.set(sha256, file.size);
  }
  for (const [sha256, expectedSize] of expected) {
    const blob = blobs.get(sha256);
    if (!blob) throw new HttpError(409, `Blob record is missing: ${sha256}`, undefined, "upload.error.manifestBlobMissing", { hash: sha256 });
    if (blob.sizeBytes !== expectedSize) {
      throw new HttpError(
        400,
        `Blob metadata does not match manifest: ${sha256}`,
        undefined,
        "upload.error.manifestBlobMismatch",
        { hash: sha256 },
      );
    }
  }
}

async function loadArchiveObjectLedger(
  runtime: AppRuntime,
  blobHashes: string[],
  corePackHashes: string[],
): Promise<ArchiveObjectLedger> {
  const database = getD1(runtime);
  const queries = [
    ...objectLookups(database, "blob", blobHashes, "ledger"),
    ...objectLookups(database, "core_pack", corePackHashes, "ledger"),
  ];
  const ledger: ArchiveObjectLedger = {
    blobs: new Map(),
    corePacks: new Map(),
  };
  if (queries.length === 0) return ledger;
  const results = await database.batch(queries.map((query) => query.statement));
  results.forEach((result, index) => {
    if (queries[index].kind === "blob") {
      for (const row of (result.results ?? []) as Array<{
        sha256: string;
        size_bytes: number;
      }>) {
        ledger.blobs.set(row.sha256, {
          sha256: row.sha256,
          sizeBytes: row.size_bytes,
        });
      }
      return;
    }
    for (const row of (result.results ?? []) as Array<{
      id: number;
      sha256: string;
      size_bytes: number;
      uncompressed_size_bytes: number;
      file_count: number;
    }>) {
      ledger.corePacks.set(row.sha256, {
        id: row.id,
        sha256: row.sha256,
        sizeBytes: row.size_bytes,
        uncompressedSizeBytes: row.uncompressed_size_bytes,
        fileCount: row.file_count,
      });
    }
  });
  return ledger;
}

function validateManifest(
  manifest: ArchiveManifest,
  metadata: ArchiveCommitMetadata,
): void {
  validateArchiveSourceManifest(sourceManifestFromArchive(manifest));

  if (manifest.game.originalTitle !== metadata.game.originalTitle) {
    throw new Error("Manifest game original title does not match metadata");
  }

  if (manifest.game.chineseTitle !== metadata.game.chineseTitle) {
    throw new Error("Manifest game Chinese title does not match metadata");
  }

  if (manifest.game.language !== metadata.game.language) {
    throw new Error("Manifest game language does not match metadata");
  }

  if (manifest.game.isOriginal !== metadata.game.isOriginal) {
    throw new Error("Manifest game originality does not match metadata");
  }

  if (manifest.game.isTranslation !== metadata.game.isTranslation) {
    throw new Error(
      "Manifest game translation declaration does not match metadata",
    );
  }

  const snapshotFields: Array<[unknown, unknown, string]> = [
    [
      manifest.archiveVersion.sourceName,
      metadata.archiveVersion.sourceName,
      "source name",
    ],
    [
      manifest.archiveVersion.sourceUrl,
      metadata.archiveVersion.sourceUrl,
      "source URL",
    ],
  ];
  for (const [manifestValue, metadataValue, field] of snapshotFields) {
    if (manifestValue !== metadataValue) {
      throw new Error(`Manifest archive ${field} does not match metadata`);
    }
  }

  if (!isSupportedLanguage(metadata.game.language)) {
    throw new Error("Unsupported game language");
  }
}

async function verifySharedPlayerAvailability(runtime: AppRuntime, manifest: ArchiveSourceManifest, verifyStorage = true): Promise<void> {
  if (!manifest.archiveVersion.sharedPlayer) return;
  const player = await getSharedArchivePlayer(runtime.db);
  if (verifyStorage) assertSharedPlayerObject(player, await runtime.bucket.head(player.object_key));
}

function validateArchiveSourceManifest(manifest: ArchiveSourceManifest): void {
  const sharedPlayer = manifest.archiveVersion.sharedPlayer;
  if (sharedPlayer != null && (
    !isRecord(sharedPlayer) || typeof sharedPlayer.path !== "string" ||
    !isSharedPlayerPath(sharedPlayer.path) || !isNonNegativeInteger(sharedPlayer.size) ||
    manifest.files.some((file) => isSharedPlayerPath(file.path)) ||
    (sharedPlayer.added === undefined
      ? manifest.archiveVersion.excludedFileCount < 1
      : sharedPlayer.added !== true || sharedPlayer.path !== "Player.exe" || sharedPlayer.size !== 0) ||
    manifest.archiveVersion.excludedSize < sharedPlayer.size
  )) throw new Error("共享播放器替换记录与归档不一致");
  validateResourceCleanupReport(manifest.archiveVersion.resourceCleanup);
  const removedResources = manifest.archiveVersion.resourceCleanup?.excluded ?? [];
  const keptPaths = new Set(manifest.files.map((file) => file.path.normalize("NFC").toLowerCase()));
  if (removedResources.some((file) => keptPaths.has(file.path.normalize("NFC").toLowerCase())) ||
      removedResources.some((file) => sharedPlayer && isSharedPlayerPath(file.path)) ||
      removedResources.length + (sharedPlayer && !sharedPlayer.added ? 1 : 0) > manifest.archiveVersion.excludedFileCount ||
      removedResources.reduce((sum, file) => sum + file.size, sharedPlayer?.size ?? 0) > manifest.archiveVersion.excludedSize) {
    throw new Error("素材排除清单与归档统计不一致");
  }
  if (manifest.schema !== "viprpg-archive.manifest.v1") {
    throw new Error("Unsupported manifest schema");
  }
  if (manifest.archiveVersion.filePolicyVersion !== FILE_POLICY_VERSION) {
    throw new Error("Unsupported file policy version");
  }
  if (manifest.archiveVersion.packerVersion !== PACKER_VERSION) {
    throw new Error("Unsupported packer version");
  }
  if (manifest.corePacks.length !== 1) {
    throw new Error("Exactly one core pack is required");
  }
  if (manifest.corePacks[0]?.id !== "core-main") {
    throw new Error("Manifest core pack id is invalid");
  }
  for (const corePack of manifest.corePacks) {
    assertCanonicalSha256(corePack.sha256, "core pack hash");
  }

  const includedSize = sumManifestFileSizes(manifest.files);
  const excludedSize = manifest.archiveVersion.excludedSize;
  if (manifest.archiveVersion.includedFileCount !== manifest.files.length) {
    throw new Error("Manifest included file count does not match files");
  }
  if (manifest.archiveVersion.includedSize !== includedSize) {
    throw new Error("Manifest included size does not match files");
  }
  if (
    manifest.archiveVersion.sourceFileCount !==
    manifest.archiveVersion.includedFileCount +
      manifest.archiveVersion.excludedFileCount
  ) {
    throw new Error(
      "Manifest source file count does not match included and excluded files",
    );
  }
  if (manifest.archiveVersion.sourceSize !== includedSize + excludedSize) {
    throw new Error(
      "Manifest source size does not match included and excluded files",
    );
  }
  const coreFiles = manifest.files.filter(
    (file) => file.storage.kind === "core_pack",
  );
  if (manifest.corePacks[0]?.fileCount !== coreFiles.length) {
    throw new Error("Manifest core pack file count does not match files");
  }
  if (
    manifest.corePacks[0]?.uncompressedSize !== sumManifestFileSizes(coreFiles)
  ) {
    throw new Error("Manifest core pack size does not match files");
  }

  const root = manifest.archiveVersion.gameRoot;
  const paths = new Set<string>();
  const main = root ? new Set(manifest.files) : null;
  for (const file of [...manifest.files, ...(manifest.extras ?? [])]) {
    validateManifestPath(file.path);
    assertCanonicalSha256(file.sha256, `file hash: ${file.path}`);
    validateCrc32(file.crc32, file.path);
    const releasePath = main?.has(file) ? root + "/" + file.path : file.path;
    const pathKey = releasePath.normalize("NFC").toLowerCase();
    if (paths.has(pathKey)) {
      throw new Error(`Duplicate file path: ${file.path}`);
    }
    paths.add(pathKey);

    if (file.storage.kind === "blob") {
      if (file.sha256 !== file.storage.blobSha256) {
        throw new Error(
          `Manifest blob hash does not match file hash: ${file.path}`,
        );
      }
    } else {
      if (file.storage.packId !== "core-main") {
        throw new Error("Unsupported core pack id");
      }
      validateManifestPath(file.storage.entry);
    }
  }

  for (const file of manifest.extras ?? []) {
    if (file.storage.kind !== "blob" || isSharedPlayerPath(gameRelativePath(file.path.normalize("NFC"), root?.normalize("NFC")) ?? "")) {
      throw new Error(`附赠内容不能使用核心包或覆盖共享播放器：${file.path}`);
    }
  }
  sumManifestFileSizes([...manifest.files, ...(manifest.extras ?? [])]);

  const isBrowserUpload =
    manifest.archiveVersion.sourceType === "browser_folder" ||
    manifest.archiveVersion.sourceType === "browser_zip" ||
    manifest.archiveVersion.sourceType === "browser_7z";
  if (
    isBrowserUpload &&
    !manifest.files.some((file) => file.path.toLowerCase() === "rpg_rt.lmt")
  ) {
    throw new Error("游戏根目录缺少 RPG_RT.lmt");
  }
}

function assertCanonicalSha256(value: string, field: string): void {
  const normalized = normalizeSha256(value);
  if (value !== normalized) {
    throw new Error(
      `${field} must be lowercase hexadecimal without whitespace`,
    );
  }
}

function sumManifestFileSizes(files: ArchiveManifest["files"]): number {
  let total = 0;
  for (const file of files) {
    total += file.size;
    if (!Number.isSafeInteger(total)) {
      throw new Error("Manifest file sizes exceed the supported range");
    }
  }
  return total;
}

export function parseArchiveSourceManifest(
  value: unknown,
): ArchiveSourceManifest {
  if (
    !isRecord(value) ||
    !isRecord(value.archiveVersion) ||
    !Array.isArray(value.corePacks) ||
    !Array.isArray(value.files) ||
    (value.extras !== undefined && !Array.isArray(value.extras))
  ) {
    throw new HttpError(400, "Source manifest structure is invalid", undefined, "upload.error.sourceManifest");
  }
  if (value.schema !== "viprpg-archive.manifest.v1") {
    throw new HttpError(400, "Source manifest schema is invalid", undefined, "upload.error.sourceManifest");
  }

  const archiveVersion = value.archiveVersion;
  if (archiveVersion.gameRoot !== undefined) {
    if (typeof archiveVersion.gameRoot !== "string" || /[:\p{Cc}]/u.test(archiveVersion.gameRoot) ||
        !["browser_zip", "browser_7z"].includes(String(archiveVersion.sourceType))) {
      throw new HttpError(400, "Invalid archive game root", undefined, "upload.error.sourceManifest");
    }
    validateManifestPath(archiveVersion.gameRoot);
  }
  if (archiveVersion.easyRpg !== undefined) {
    try { parseEasyRpgConfig(archiveVersion.easyRpg); }
    catch { throw new HttpError(400, "EasyRPG 运行配置无效", undefined, "upload.error.engineConfig"); }
  }
  if (
    typeof archiveVersion.filePolicyVersion !== "string" ||
    typeof archiveVersion.packerVersion !== "string" ||
    !["browser_folder", "browser_zip", "browser_7z", "preindexed_manifest"].includes(
      String(archiveVersion.sourceType),
    ) ||
    !isNonNegativeInteger(archiveVersion.sourceFileCount) ||
    !isNonNegativeInteger(archiveVersion.sourceSize) ||
    !isNonNegativeInteger(archiveVersion.includedFileCount) ||
    !isNonNegativeInteger(archiveVersion.includedSize) ||
    !isNonNegativeInteger(archiveVersion.excludedFileCount) ||
    !isNonNegativeInteger(archiveVersion.excludedSize)
  ) {
    throw new HttpError(400, "Source manifest archive fields are invalid", undefined, "upload.error.sourceManifest");
  }
  for (const corePack of value.corePacks) {
    if (
      !isRecord(corePack) ||
      typeof corePack.id !== "string" ||
      typeof corePack.sha256 !== "string" ||
      !isNonNegativeInteger(corePack.size) ||
      !isNonNegativeInteger(corePack.uncompressedSize) ||
      !isNonNegativeInteger(corePack.fileCount) ||
      corePack.format !== "zip" ||
      corePack.compression !== "deflate-low"
    ) {
      throw new HttpError(400, "Source manifest core pack fields are invalid", undefined, "upload.error.sourceManifestEntry");
    }
  }
  for (const file of [...value.files, ...((value.extras ?? []) as unknown[])]) {
    if (
      !isRecord(file) ||
      typeof file.path !== "string" ||
      typeof file.pathSortKey !== "string" ||
      !["map", "database", "asset", "runtime", "metadata", "other"].includes(
        String(file.role),
      ) ||
      typeof file.sha256 !== "string" ||
      !isNonNegativeInteger(file.crc32) ||
      !isNonNegativeInteger(file.size) ||
      (file.mtimeMs !== null &&
        (typeof file.mtimeMs !== "number" || !Number.isFinite(file.mtimeMs))) ||
      (file.pathBytesB64 !== undefined &&
        !isNullableString(file.pathBytesB64)) ||
      !isRecord(file.storage)
    ) {
      throw new HttpError(400, "Source manifest file fields are invalid", undefined, "upload.error.sourceManifestEntry");
    }
    if (file.storage.kind === "blob") {
      if (typeof file.storage.blobSha256 !== "string")
        throw new HttpError(400, "Source manifest blob reference is invalid", undefined, "upload.error.sourceManifestEntry");
    } else if (file.storage.kind === "core_pack") {
      if (
        typeof file.storage.packId !== "string" ||
        typeof file.storage.entry !== "string"
      )
        throw new HttpError(
          400,
          "Source manifest core pack reference is invalid",
          undefined,
          "upload.error.sourceManifestEntry",
        );
    } else {
      throw new HttpError(400, "Source manifest storage kind is invalid", undefined, "upload.error.sourceManifestEntry");
    }
  }

  return value as unknown as ArchiveSourceManifest;
}

function parseManifestJson(manifestJson: string): ArchiveManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestJson);
  } catch {
    throw new HttpError(400, "Manifest JSON is invalid", undefined, "upload.error.manifestInput");
  }

  parseArchiveSourceManifest(parsed);
  if (!isRecord(parsed) || !isRecord(parsed.game)) {
    throw new HttpError(400, "Manifest structure is invalid", undefined, "upload.error.manifestInput");
  }
  const game = parsed.game;
  if (
    typeof game.originalTitle !== "string" ||
    (game.chineseTitle !== null && typeof game.chineseTitle !== "string") ||
    typeof game.language !== "string" ||
    typeof game.isOriginal !== "boolean" ||
    typeof game.isTranslation !== "boolean"
  ) {
    throw new HttpError(400, "Manifest game fields are invalid", undefined, "upload.error.manifestInput");
  }
  const fullArchiveVersion = parsed.archiveVersion;
  if (
    !isRecord(fullArchiveVersion) ||
    !isNullableString(fullArchiveVersion.sourceName) ||
    !isNullableString(fullArchiveVersion.sourceUrl) ||
    typeof fullArchiveVersion.createdAt !== "string"
  ) {
    throw new HttpError(400, "Manifest archive fields are invalid", undefined, "upload.error.manifestInput");
  }

  return parsed as ArchiveManifest;
}

function validateManifestPath(path: string): void {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`Invalid manifest path: ${path}`);
  }
}

function validateCrc32(value: number, path: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`Invalid CRC32 for manifest file: ${path}`);
  }
}

type ParsedArchiveCommitMetadata = Omit<ArchiveCommitMetadata, "game" | "admin"> & {
  game: Omit<ArchiveCommitMetadata["game"], "status"> & { status: "published" };
  admin?: Omit<NonNullable<ArchiveCommitMetadata["admin"]>, "status"> & { status?: "published" | "deleted" };
};

function normalizeMetadata(
  metadata: ArchiveCommitMetadata,
): ParsedArchiveCommitMetadata {
  if (
    !isRecord(metadata) ||
    !isRecord(metadata.game) ||
    !isRecord(metadata.archiveVersion) ||
    !isRecord(metadata.target)
  ) {
    throw new HttpError(400, "Upload metadata is incomplete", undefined, "upload.error.metadataIncomplete");
  }

  const game = metadata.game;
  const archiveVersion = metadata.archiveVersion;
  const target = metadata.target;
  if (
    typeof game.originalTitle !== "string" ||
    !isNullableString(game.chineseTitle) ||
    !isNullableString(game.description) ||
    !isNullableString(game.originalReleaseDate) ||
    !isEnum(game.originalReleasePrecision, [
      "year",
      "month",
      "day",
      "unknown",
    ] as const) ||
    !isEnum(game.engineFamily, [
      "rpg_maker_2000",
      "rpg_maker_2003",
      "rpg_maker_2003_maniac",
      "rpg_maker_xp",
      "rpg_maker_vx",
      "rpg_maker_vx_ace",
      "rpg_maker_mv",
      "rpg_maker_mz",
      "rpg_maker_unite",
      "other",
    ] as const) ||
    typeof game.isOriginal !== "boolean" ||
    typeof game.isTranslation !== "boolean" ||
    typeof game.language !== "string" ||
    (game.status !== undefined && !isEnum(game.status, ["processing", "published", "hidden"] as const)) ||
    !isRecord(game.extra) ||
    typeof game.coverBlobSha256 !== "string" ||
    !Array.isArray(game.previewBlobSha256s)
  ) {
    throw new HttpError(400, "Upload metadata game fields are invalid", undefined, "upload.error.metadataFields");
  }
  if (!isLanguageCode(game.language)) {
    throw new HttpError(400, "Unsupported game language", undefined, "upload.error.language");
  }
  const releaseDate = parseOriginalReleaseDate(game.originalReleaseDate);
  if (!releaseDate || releaseDate.precision !== game.originalReleasePrecision) {
    throw new HttpError(400, ORIGINAL_RELEASE_DATE_FORMAT_ERROR, undefined, "upload.error.releaseDate");
  }
  if (!isArchiveEngineFamily(game.engineFamily)) {
    throw new HttpError(400, "非 RPG Maker 2000/2003 系游戏不能通过归档上传", undefined, "upload.error.archiveEngine");
  }
  if (game.isOriginal && game.isTranslation) {
    throw new HttpError(400, "原创声明与翻译声明不能同时选择", undefined, "upload.error.originalAndTranslation");
  }
  if (
    game.extra.usesUnsupportedManiac !== undefined &&
    typeof game.extra.usesUnsupportedManiac !== "boolean"
  ) {
    throw new HttpError(400, "Maniac 语法声明必须为布尔值", undefined, "upload.error.maniacType");
  }

  if (
    !isNullableString(archiveVersion.sourceName) ||
    !isNullableString(archiveVersion.sourceUrl)
  ) {
    throw new HttpError(400, "Upload metadata archive fields are invalid", undefined, "upload.error.metadataFields");
  }
  if (target.mode !== "create" && target.mode !== "update") {
    throw new HttpError(400, "Invalid upload target mode", undefined, "upload.error.targetMode");
  }
  if (
    (target.mode === "update" &&
      (!Number.isSafeInteger(target.workId) || (target.workId ?? 0) <= 0)) ||
    (target.mode === "create" && target.workId !== null)
  ) {
    throw new HttpError(400, "Invalid upload target game", undefined, "upload.error.targetGame");
  }
  if (
    !Array.isArray(metadata.tags) ||
    !Array.isArray(metadata.workTitles) ||
    !Array.isArray(metadata.workStaff)
  ) {
    throw new HttpError(400, "Upload metadata lists are invalid", undefined, "upload.error.metadataList");
  }
  if (
    metadata.characters !== undefined &&
    !Array.isArray(metadata.characters)
  ) {
    throw new HttpError(400, "Upload metadata characters are invalid", undefined, "upload.error.metadataCharacter");
  }

  const media = normalizeWorkMedia(game.coverBlobSha256, normalizeOptionalHashList(game.previewBlobSha256s));
  const tags = normalizeWorkTags(metadata.tags.map((tag) => requireString(tag, "tag")));

  const workTitles = metadata.workTitles
    .map((title) => {
      if (
        !isRecord(title) ||
        typeof title.title !== "string" ||
        !isNullableString(title.language) ||
        title.titleType !== "alias"
      ) {
        throw new HttpError(400, "Upload metadata title is invalid", undefined, "upload.error.metadataTitle");
      }
      if (title.language !== null && !isLanguageCode(title.language)) {
        throw new HttpError(400, "Upload metadata title language is invalid", undefined, "upload.error.metadataTitle");
      }
      return {
        title: title.title.trim(),
        language: title.language?.trim() || null,
        titleType: "alias" as const,
      };
    })
    .filter((title) => title.title);

  const characters = (metadata.characters ?? []).map((character, index) => {
    if (
      !isRecord(character) ||
      !isEnum(character.roleKey, [
        "main",
        "supporting",
        "cameo",
        "mentioned",
        "other",
      ] as const) ||
      !Number.isSafeInteger(character.spoilerLevel) ||
      character.spoilerLevel < 0 ||
      !(
        character.sortOrder === null ||
        Number.isSafeInteger(character.sortOrder)
      ) ||
      !isNullableString(character.notes)
    ) {
      throw new HttpError(400, "Upload metadata character is invalid", undefined, "upload.error.metadataCharacter");
    }
    return {
      ...parseCharacterCreditSelection({
        selection: character.selection,
        roleKey: character.roleKey,
        portrait: character.portrait,
        faceSheetBlobSha256s: character.faceSheetBlobSha256s,
      }),
      roleKey: character.roleKey,
      spoilerLevel: character.spoilerLevel,
      sortOrder: character.sortOrder ?? index + 1,
      notes: character.notes?.trim() || null,
    };
  });

  const workStaff = metadata.workStaff
    .map((staff) => {
      if (
        !isRecord(staff) ||
        !isEnum(staff.roleKey, [
          "author",
          "scenario",
          "graphics",
          "music",
          "planning",
          "programming",
          "translator",
          "other",
        ] as const) ||
        !isNullableString(staff.roleLabel) ||
        !isNullableString(staff.notes)
      ) {
        throw new HttpError(400, "Upload metadata staff entry is invalid", undefined, "upload.error.metadataStaff");
      }
      return {
        selection: parseCreatorSelection(staff.selection),
        roleKey: staff.roleKey,
        roleLabel: staff.roleLabel?.trim() || null,
        notes: staff.notes?.trim() || null,
      };
    })
    .filter(uniqueStaffEntry());
  if (
    !game.isTranslation &&
    workStaff.some((staff) => staff.roleKey === "translator")
  ) {
    throw new HttpError(400, "非翻译作品不能填写译者。", undefined, "upload.error.translators");
  }

  if (!game.originalTitle.trim()) {
    throw new HttpError(400, "游戏原名不能为空", undefined, "upload.error.originalTitle");
  }
  let admin: ParsedArchiveCommitMetadata["admin"];
  if (metadata.admin !== undefined) {
    if (!isRecord(metadata.admin) || target.mode !== "update" ||
      (metadata.admin.status !== undefined && !isEnum(metadata.admin.status, ["published", "hidden", "deleted"] as const)) ||
      !Array.isArray(metadata.admin.externalLinks) || metadata.admin.externalLinks.some((link) =>
        !isRecord(link) || typeof link.label !== "string" || typeof link.url !== "string" || typeof link.linkType !== "string")) {
      throw new HttpError(400, "后台作品设置不合法", undefined, "upload.error.adminSettings");
    }
    const externalLinks = normalizeExternalLinks(metadata.admin.externalLinks);
    if (externalLinks.some((link) => link.linkType === "download_page")) {
      throw new HttpError(400, "本站归档不能同时填写外部下载地址", undefined, "upload.error.archiveExternal");
    }
    admin = { status: metadata.admin.status === "hidden" ? "published" : metadata.admin.status, externalLinks };
  }

  const visibilityInput = legacyWorkVisibilityInput({ ...game, status: metadata.admin?.status ?? game.status });
  const visibility = parseWorkVisibility(visibilityInput, []);
  return {
    ...metadata,
    admin,
    game: {
      ...metadata.game,
      ...(visibilityInput.audience !== undefined ? { audience: visibility.audience } : {}),
      ...(visibilityInput.showOnHome !== undefined ? { showOnHome: visibility.showOnHome } : {}),
      status: "published",
      originalTitle: game.originalTitle.trim(),
      chineseTitle: normalizeNullableWorkText(game.chineseTitle),
      description: normalizeNullableWorkText(game.description),
      genre: parseWorkGenre(game.genre),
      extra: {
        ...game.extra,
        ...(game.extra.referenceDuration !== undefined ? { referenceDuration: parseWorkReferenceDuration(game.extra.referenceDuration) } : {}),
        moreInfo: parseWorkMoreInfo(game.extra.moreInfo),
        usesUnsupportedManiac:
          game.engineFamily === "rpg_maker_2003_maniac" &&
          game.extra.usesUnsupportedManiac === true,
      },
      originalReleaseDate: releaseDate.value,
      originalReleasePrecision: releaseDate.precision,
      language: game.language.trim(),
      ...media,
    },
    target: { mode: target.mode, workId: target.workId },
    archiveVersion: {
      ...metadata.archiveVersion,
      sourceName: archiveVersion.sourceName?.trim() || null,
      sourceUrl: normalizeHttpUrl(archiveVersion.sourceUrl, "发布地址"),
    },
    workTitles,
    characters,
    workStaff,
    tags,
  };
}

function normalizeNullableWorkText(value: string | null): string | null {
  return value === null ? null : value.trim();
}

function metadataImageBlobHashes(metadata: ArchiveCommitMetadata): string[] {
  return unique([
    metadata.game.coverBlobSha256,
    ...metadata.game.previewBlobSha256s,
    ...(metadata.characters ?? []).flatMap((credit) => [
      ...credit.faceSheetBlobSha256s,
      ...(credit.portrait ? [credit.portrait.blobSha256] : []),
    ]),
  ]);
}

async function resolveTargetWork(
  runtime: AppRuntime,
  metadata: ParsedArchiveCommitMetadata,
  user: ArchiveUser,
  existingJobWorkId: number | null,
  importJobId: number,
): Promise<number> {
  const game = metadata.game;
  if (metadata.target.mode === "update") {
    if (existingJobWorkId !== metadata.target.workId) {
      throw new HttpError(409, "导入任务与更新目标不匹配", undefined, "upload.error.targetMismatch");
    }
    if (!metadata.target.workId) {
      throw new HttpError(403, "无权更新此游戏", undefined, "upload.error.targetPermission");
    }
    const current = await assertWorkCanReceiveArchive(runtime, metadata.target.workId, user);
    if (current.status === "deleted" && !metadata.admin) {
      throw new HttpError(403, "已删除作品须从后台维护", undefined, "upload.error.targetDeleted");
    }
    const adminEdit = Boolean(metadata.admin) || current.is_uploader !== 1 || !hasPermission(user, "work.update_own");
    const preservedWork = adminEdit && !hasPermission(user, "work.metadata.update_any")
      ? await getWorkForAdminEdit(runtime, metadata.target.workId) : null;
    if (adminEdit && !hasPermission(user, "work.metadata.update_any") && !preservedWork)
      throw new HttpError(404, "作品不存在", undefined, "comment.error.workMissing");
    if (preservedWork) metadata.tags = preservedWork.tags;
    const visibility = parseWorkVisibility(game, metadata.tags, { audience: current.audience, showOnHome: current.show_on_home === 1 });
    const constrainedCurrent = constrainWorkVisibility({ audience: current.audience, showOnHome: current.show_on_home === 1 }, metadata.tags);
    if (adminEdit && !hasPermission(user, "work.status.update_any") &&
      (visibility.audience !== constrainedCurrent.audience || visibility.showOnHome !== constrainedCurrent.showOnHome))
      throw new HttpError(403, "没有调整作品可见性的权限", undefined, "upload.error.visibilityPermission");
    Object.assign(game, visibility);
    if (adminEdit && (metadata.admin?.status ?? game.status) !== current.status && !hasPermission(user, "work.status.update_any")) {
      throw new HttpError(403, "没有调整作品状态的权限", undefined, "upload.error.statusPermission");
    }
    if (adminEdit) game.originalTitle = current.original_title;
    if (preservedWork) {
      const work = preservedWork;
      if (game.engineFamily !== work.engineFamily) {
        throw new HttpError(403, "修改游戏引擎需要作品信息编辑权限", undefined, "upload.error.editEnginePermission");
      }
      Object.assign(game, {
        ...parseWorkVisibility(game, work.tags, work),
        chineseTitle: work.chineseTitle, description: work.description, genre: work.genre,
        isOriginal: work.isOriginal, isTranslation: work.isTranslation, language: work.language,
        originalReleaseDate: work.originalReleaseDate, originalReleasePrecision: work.originalReleasePrecision,
        coverBlobSha256: work.media.find((media) => media.role === "cover")?.blobSha256 ?? "",
        previewBlobSha256s: work.media.filter((media) => media.role === "preview").map((media) => media.blobSha256),
        extra: {},
      });
    }
    await assertTranslationLanguageChangeAllowed(
      runtime,
      metadata.target.workId,
      game.language,
    );
    return metadata.target.workId;
  }

  if (existingJobWorkId) {
    if (!(await canEditWork(runtime, existingJobWorkId, user))) {
      throw new HttpError(403, "当前账户无权编辑此上传任务对应的作品", undefined, "upload.error.importOwner");
    }
    const identity = await getD1(runtime)
      .prepare(
        `SELECT original_title,language,is_original,is_translation,status,audience,show_on_home FROM works WHERE id=? LIMIT 1`,
      )
      .bind(existingJobWorkId)
      .first<{
        original_title: string;
        language: string;
        is_original: number;
        is_translation: number;
        status: string;
        audience: WorkAudience;
        show_on_home: number;
      }>();
    if (
      !identity ||
      identity.status === "deleted" ||
      identity.original_title !== game.originalTitle ||
      identity.language !== game.language ||
      identity.is_original !== (game.isOriginal ? 1 : 0) ||
      identity.is_translation !== (game.isTranslation ? 1 : 0)
    )
      throw new HttpError(409, "导入任务的游戏身份或语言属性不匹配", undefined, "upload.error.importIdentity");
    Object.assign(game, parseWorkVisibility(game, metadata.tags, { audience: identity.audience, showOnHome: identity.show_on_home === 1 }));
    return existingJobWorkId;
  }

  const database = getD1(runtime);
  const visibility = parseWorkVisibility(game, metadata.tags);
  Object.assign(game, visibility);
  const result = await database
    .prepare(
      `INSERT INTO works (
        original_title, chinese_title, description, genre, is_original, is_translation, language,
        original_release_date, original_release_precision, engine_family, status, extra_json,
        audience, show_on_home, created_by_user_id, published_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?, ?, NULL)`,
    )
    .bind(
      game.originalTitle,
      game.chineseTitle,
      game.description,
      game.genre ?? null,
      game.isOriginal ? 1 : 0,
      game.isTranslation ? 1 : 0,
      game.language,
      game.originalReleaseDate,
      game.originalReleasePrecision,
      game.engineFamily,
      jsonText(game.extra),
      visibility.audience,
      visibility.showOnHome ? 1 : 0,
      user.id,
    )
    .run();
  const workId = result.meta.last_row_id;
  if (!Number.isSafeInteger(workId)) throw new Error("Game was not created");
  try {
    await database.batch([
      database
        .prepare(`INSERT INTO work_uploaders (work_id, user_id) VALUES (?, ?)`)
        .bind(workId, user.id),
      database
        .prepare(
          `UPDATE import_jobs SET work_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        )
        .bind(workId, importJobId),
    ]);
  } catch (error) {
    await database
      .prepare(`DELETE FROM works WHERE id = ? AND status = 'processing'`)
      .bind(workId)
      .run();
    throw error;
  }
  return workId as number;
}

async function canEditWork(
  runtime: AppRuntime,
  workId: number,
  user: ArchiveUser,
): Promise<boolean> {
  if (
    user.status !== "active" ||
    !user.permissionKeys.includes("work.update_own")
  )
    return false;
  const row = await getD1(runtime)
    .prepare(
      `SELECT 1 AS allowed FROM work_uploaders wu JOIN works w ON w.id=wu.work_id WHERE wu.work_id = ? AND wu.user_id = ? AND w.status <> 'deleted' LIMIT 1`,
    )
    .bind(workId, user.id)
    .first<{ allowed: number }>();
  return Boolean(row);
}

function isSupportedLanguage(value: string): boolean {
  return isLanguageCode(value);
}

async function findReusableDraftByManifest(
  runtime: AppRuntime,
  workId: number,
  manifestSha256: string,
  uploaderId: number,
): Promise<ArchiveVersionLookupRow | null> {
  const row = await getD1(runtime)
    .prepare(
      `SELECT
        av.id,
        av.status,
        av.uploader_id,
        av.purged_at
      FROM archive_versions av
      WHERE av.work_id = ?
        AND av.manifest_sha256 = ?
      LIMIT 1`,
    )
    .bind(workId, manifestSha256)
    .first<ArchiveVersionLookupRow>();

  if (!row) {
    return null;
  }

  if (row.purged_at) {
    throw new HttpError(409, "相同清单的历史快照已最终清理，不能重新提交", undefined, "upload.error.snapshotPurged");
  }

  // A failed commit can leave processing state after the immutable row is inserted.
  // Only its uploader may resume it; every published row stays immutable.
  if (row.status === "processing" && row.uploader_id === uploaderId) {
    return row;
  }

  throw new HttpError(409, "相同清单的历史快照已存在，不能覆盖不可变快照", undefined, "upload.error.snapshotExists");
}

async function finalizeArchiveCommit(
  runtime: AppRuntime,
  input: {
    importJobId: number;
    workId: number;
    archiveVersionId: number;
    manifest: ArchiveManifest;
    metadata: ParsedArchiveCommitMetadata;
    missingBlobCount: number;
    missingCorePackCount: number;
    excludedFileTypes: ExcludedFileTypeSummary[];
    user: ArchiveUser;
  },
): Promise<void> {
  const database = getD1(runtime);
  const game = input.metadata.game;
  const visibility = parseWorkVisibility(game, input.metadata.tags);
  const status = input.metadata.admin?.status ?? game.status;
  const keepDeleted = input.metadata.admin && input.metadata.admin.status === undefined ? 1 : 0;
  const characters = input.metadata.characters ?? [];
  const statements: D1PreparedStatement[] = [];
  const canEditOwnWork = !input.metadata.admin && await canEditWork(runtime, input.workId, input.user);
  const canUpdateMetadata = input.metadata.target.mode === "create" ||
    hasPermission(input.user, "work.metadata.update_any") || canEditOwnWork;
  const canUpdateStatus = input.metadata.target.mode === "create" ||
    hasPermission(input.user, "work.status.update_any") || canEditOwnWork;
  if (canUpdateMetadata) {
    statements.push(
      database
        .prepare(
          `UPDATE works
         SET original_title = ?,
           chinese_title = ?,
           description = ?,
           genre = CASE WHEN ? THEN genre ELSE ? END,
           is_original = ?,
           is_translation = ?,
           language = ?,
           original_release_date = ?,
           original_release_precision = ?,
           engine_family = ?,
           ${canUpdateStatus ? "audience = CASE WHEN ?='public' AND (audience<>'public' OR status<>'published') THEN 'maintainers' ELSE ? END, show_on_home = ?, status = CASE WHEN ?=1 AND status='deleted' THEN status ELSE ? END," : ""}
           extra_json = ?,
           ${canUpdateStatus ? "published_at = CASE WHEN ? = 'published' AND (?=0 OR status<>'deleted') THEN COALESCE(published_at, CURRENT_TIMESTAMP) ELSE published_at END," : ""}
           updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND (status <> 'deleted' OR ?)`,
        )
        .bind(
          game.originalTitle,
          game.chineseTitle,
          game.description,
          game.genre === undefined ? 1 : 0,
          game.genre ?? null,
          game.isOriginal ? 1 : 0,
          game.isTranslation ? 1 : 0,
          game.language,
          game.originalReleaseDate,
          game.originalReleasePrecision,
          game.engineFamily,
          ...(canUpdateStatus ? [visibility.audience, visibility.audience, visibility.showOnHome ? 1 : 0, keepDeleted, status] : []),
          jsonText(game.extra),
          ...(canUpdateStatus ? [status, keepDeleted] : []),
          input.workId,
          input.metadata.admin && hasPermission(input.user, "work.status.update_any") ? 1 : 0,
        ),
    );

    statements.push(
      database
        .prepare(`DELETE FROM work_titles WHERE work_id = ?`)
        .bind(input.workId),
    );
    for (const title of input.metadata.workTitles) {
      statements.push(
        database
          .prepare(
            `INSERT OR IGNORE INTO work_titles (
               work_id, title, language, title_type, is_searchable
             ) VALUES (?, ?, ?, ?, 1)`,
          )
          .bind(input.workId, title.title, title.language, title.titleType),
      );
    }

    statements.push(
      database
        .prepare(`DELETE FROM work_staff WHERE work_id = ?`)
        .bind(input.workId),
    );
    statements.push(
      ...(await prepareWorkStaffStatements({
        database,
        workId: input.workId,
        credits: input.metadata.workStaff,
        submitter: { user: input.user, origin: runtime.origin },
      })),
    );

    statements.push(
      ...(await prepareWorkCharacterStatements({
        database,
        workId: input.workId,
        credits: characters,
        source: input.metadata.admin ? "admin" : "user",
        actorUserId: input.user.id,
      })),
    );

    statements.push(
      ...workTagStatements(database, input.workId, input.metadata.tags, input.metadata.admin ? "admin" : "uploader"),
      ...workMediaStatements(database, input.workId, game.coverBlobSha256, game.previewBlobSha256s),
    );
    if (canUpdateStatus && visibility.audience === "public") statements.push(
      database.prepare("UPDATE works SET audience='public' WHERE id=? AND audience<>'public'").bind(input.workId),
    );
  } else {
    statements.push(database.prepare(`UPDATE works SET updated_at=CURRENT_TIMESTAMP
      ${canUpdateStatus ? ", audience=?, show_on_home=?, status=CASE WHEN ?=1 AND status='deleted' THEN status ELSE ? END, published_at=CASE WHEN ?='published' AND (?=0 OR status<>'deleted') THEN COALESCE(published_at,CURRENT_TIMESTAMP) ELSE published_at END" : ""}
      WHERE id=?`).bind(...(canUpdateStatus ? [visibility.audience, visibility.showOnHome ? 1 : 0, keepDeleted, status, status, keepDeleted] : []), input.workId));
  }
  statements.push(database.prepare(`DELETE FROM work_external_links WHERE work_id=?${input.metadata.admin ? "" : " AND link_type='download_page'"}`).bind(input.workId));
  for (const link of input.metadata.admin?.externalLinks ?? []) {
    statements.push(database.prepare(`INSERT INTO work_external_links(work_id,label,url,link_type) VALUES(?,?,?,?)`).bind(input.workId, link.label, link.url, link.linkType));
  }

  statements.push(
    database
      .prepare(
        `UPDATE archive_versions SET is_current = 0
       WHERE work_id = ? AND id <> ?`,
      )
      .bind(input.workId, input.archiveVersionId),
    database
      .prepare(
        `UPDATE archive_versions
       SET status = 'published',
         is_current = 1,
         deleted_at = NULL,
         published_at = COALESCE(published_at, CURRENT_TIMESTAMP)
       WHERE id = ? AND work_id = ? AND purged_at IS NULL`,
      )
      .bind(input.archiveVersionId, input.workId),
    database
      .prepare(
        `UPDATE import_jobs
       SET work_id = ?,
          archive_version_id = ?,
          status = 'completed',
          source_name = COALESCE(?, source_name),
         source_size_bytes = ?,
         file_count = ?,
         excluded_file_count = ?,
         excluded_size_bytes = ?,
          file_policy_version = ?,
          missing_blob_count = ?,
          missing_core_pack_count = ?,
          failed_stage = NULL,
         error_message = NULL,
         updated_at = CURRENT_TIMESTAMP,
         completed_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      )
      .bind(
        input.workId,
        input.archiveVersionId,
        input.manifest.archiveVersion.sourceName,
        input.manifest.archiveVersion.sourceSize,
        input.manifest.archiveVersion.includedFileCount,
        input.manifest.archiveVersion.excludedFileCount,
        input.manifest.archiveVersion.excludedSize,
        input.manifest.archiveVersion.filePolicyVersion,
        input.missingBlobCount,
        input.missingCorePackCount,
        input.importJobId,
      ),
    database
      .prepare(
        `DELETE FROM import_job_excluded_file_types WHERE import_job_id = ?`,
      )
      .bind(input.importJobId),
  );

  for (const item of input.excludedFileTypes) {
    statements.push(
      database
        .prepare(
          `INSERT OR IGNORE INTO import_job_excluded_file_types (
           import_job_id, file_type, file_count, total_size_bytes, example_path
         ) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(
          input.importJobId,
          item.fileType,
          item.fileCount,
          item.totalSizeBytes,
          item.examplePath,
        ),
    );
  }

  statements.push(timelineStatement(database, { userId: input.user.id, kind: "upload",
    action: input.metadata.target.mode === "create" ? "上传了作品" : "上传了新版本",
    eventKey: `archive-upload:${input.archiveVersionId}`, workId: input.workId,
    predicate: "EXISTS(SELECT 1 FROM archive_versions WHERE id=? AND work_id=? AND status='published' AND purged_at IS NULL) AND EXISTS(SELECT 1 FROM import_jobs WHERE id=? AND status='completed')",
    args: [input.archiveVersionId, input.workId, input.importJobId] }));
  await auditedEntityBatch(database, statements, {
    actor: input.user, eventType: "archive_work_commit", targets: [{ type: "work", id: input.workId }],
    snapshot: workEditAuditSnapshot(input.workId, characters, []), source: input.metadata.admin ? "admin" : "owned",
    permission: input.metadata.target.mode === "create" ? "import_job.create"
      : input.metadata.admin ? "work.distribution.update_any"
      : hasPermission(input.user, "work.metadata.update_any") ? "work.metadata.update_any" : "work.update_own",
    context: { archiveVersionId: input.archiveVersionId, importJobId: input.importJobId, mode: input.metadata.target.mode },
  });
}

async function insertArchiveVersion(
  runtime: AppRuntime,
  input: {
    workId: number;
    manifest: ArchiveManifest;
    metadata: ArchiveCommitMetadata;
    manifestSha256: string;
    uniqueBlobSizeBytes: number;
    corePackSizeBytes: number;
    estimatedR2GetCount: number;
    uploaderId: number;
  },
): Promise<number> {
  const manifest = input.manifest;
  const webPlayTotals = calculateWebPlayTotals(manifest);

  const result = await getD1(runtime)
    .prepare(
      `INSERT INTO archive_versions (
        work_id,
        source_name,
        source_url,
        manifest_sha256,
        file_policy_version,
        packer_version,
        source_type,
        source_file_count,
        source_size_bytes,
        excluded_file_count,
        excluded_size_bytes,
        total_files,
        total_size_bytes,
        unique_blob_size_bytes,
        core_pack_count,
        core_pack_size_bytes,
        estimated_r2_get_count,
        web_play_file_count,
        web_play_size_bytes,
        uses_shared_player,
        embedded_player_size_bytes,
        netplay_service,
        is_current,
        uploader_id,
        status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'processing')`,
    )
    .bind(
      input.workId,
      input.metadata.archiveVersion.sourceName,
      input.metadata.archiveVersion.sourceUrl,
      input.manifestSha256,
      manifest.archiveVersion.filePolicyVersion,
      manifest.archiveVersion.packerVersion,
      manifest.archiveVersion.sourceType,
      manifest.archiveVersion.sourceFileCount,
      manifest.archiveVersion.sourceSize,
      manifest.archiveVersion.excludedFileCount,
      manifest.archiveVersion.excludedSize,
      manifest.files.length + (manifest.extras?.length ?? 0),
      manifest.archiveVersion.includedSize + sumManifestFileSizes(manifest.extras ?? []),
      input.uniqueBlobSizeBytes,
      manifest.corePacks.length,
      input.corePackSizeBytes,
      input.estimatedR2GetCount,
      webPlayTotals.fileCount,
      webPlayTotals.sizeBytes,
      manifest.archiveVersion.sharedPlayer ? 1 : 0,
      manifest.files.filter((file) => isSharedPlayerPath(file.path)).reduce((sum, file) => sum + file.size, 0),
      manifest.archiveVersion.easyRpg?.netplay ? 0 : null,
      input.uploaderId,
    )
    .run();
  const archiveVersionId = Number(result.meta.last_row_id);
  if (!Number.isSafeInteger(archiveVersionId) || archiveVersionId <= 0) {
    throw new Error("Archive version was not created");
  }
  return archiveVersionId;
}

async function writeArchiveObjectLinks(
  runtime: AppRuntime,
  input: {
    archiveVersionId: number;
    blobHashes: string[];
    corePacks: CorePackMetadata[];
  },
): Promise<void> {
  const database = getD1(runtime);
  const statements: D1PreparedStatement[] = [];
  const blobHashes = unique(input.blobHashes);
  const corePacks = new Map(input.corePacks.map(pack => [pack.sha256, pack.id]));
  for (const [table, hashes] of [
    ["blobs", blobHashes],
    ["core_packs", [...corePacks.keys()]],
  ] as const) {
    // A reused object keeps its first archive. Avoid rewriting the same value.
    for (const chunk of chunkArray(hashes, OBJECT_LOOKUP_BATCH)) {
      const match = chunk.length === 1 ? "WHERE o.sha256=?" : "FROM json_each(?) h WHERE o.sha256=h.value";
      statements.push(database.prepare(`UPDATE ${table} AS o SET first_seen_archive_version_id=?
        ${match} AND o.status='active' AND o.first_seen_archive_version_id IS NULL`)
        .bind(input.archiveVersionId, chunk.length === 1 ? chunk[0] : JSON.stringify(chunk)));
    }
  }
  // Bind the archive ID once per statement, leaving 99 positions for objects.
  for (const [table, column, ids] of [
    ["archive_version_blob_refs", "blob_sha256", blobHashes],
    ["archive_version_core_pack_refs", "core_pack_id", uniqueNumbers([...corePacks.values()])],
  ] as const) {
    for (const chunk of chunkArray<string | number>(ids, 99)) {
      statements.push(database.prepare(`INSERT OR IGNORE INTO ${table} (archive_version_id,${column})
        VALUES ${chunk.map(() => "(?1,?)").join(",")}`).bind(input.archiveVersionId, ...chunk));
    }
  }
  if (statements.length) await database.batch(statements);
}

function sumUniqueBlobBytes(manifest: ArchiveManifest): number {
  const seen = new Set<string>();
  let total = 0;

  for (const file of [...manifest.files, ...(manifest.extras ?? [])]) {
    if (file.storage.kind !== "blob") {
      continue;
    }

    const sha256 = file.storage.blobSha256;
    if (seen.has(sha256)) continue;
    seen.add(sha256);
    total += file.size;
  }

  return total;
}

function calculateWebPlayTotals(manifest: ArchiveManifest): {
  fileCount: number;
  sizeBytes: number;
} {
  let fileCount = 0;
  let sizeBytes = 0;

  for (const file of manifest.files) {
    if (shouldSkipWebPlayLocalWrite(file.path)) {
      continue;
    }

    fileCount += 1;
    sizeBytes += file.size;
  }

  return {
    fileCount,
    sizeBytes,
  };
}

function jsonText(value: Record<string, unknown>): string {
  return JSON.stringify(value ?? {});
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function uniqueStaffEntry(): (
  staff: ArchiveCommitMetadata["workStaff"][number],
) => boolean {
  const seen = new Set<string>();
  return (staff) => {
    const key = `${staff.roleKey}\u0000${creatorSelectionKey(staff.selection)}`;
    if (seen.has(key)) throw new HttpError(400, "已有这条署名，请移除重复项。", undefined, "upload.error.duplicateCredit");
    seen.add(key);
    return true;
  };
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isEnum<const T extends string>(
  value: unknown,
  values: readonly T[],
): value is T {
  return typeof value === "string" && values.includes(value as T);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new HttpError(400, `Upload metadata ${field} is invalid`, undefined, "upload.error.metadataField", { field });
  }
  return value;
}

function normalizeOptionalHashList(values: unknown[]): string[] {
  return unique(
    values
      .map((value) => requireString(value, "image hash").trim())
      .filter(Boolean)
      .map((value) => normalizeSha256(value)),
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
