import { getD1 } from "@/app/.server/db/d1";
import type { AppRuntime } from "@/app/.server/runtime";
import { hasPermission } from "@/lib/authz/permissions";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { HttpError } from "@/lib/http";
import type { MessageKey } from "@/lib/i18n/core";

export type ImportJobStatus =
  | "created"
  | "preflighted"
  | "uploading_source"
  | "awaiting_metadata"
  | "uploading_metadata"
  | "committing"
  | "completed"
  | "failed"
  | "canceled"
  | "expired";

export const RECOVERABLE_IMPORT_JOB_STATUSES: readonly ImportJobStatus[] = [
  "awaiting_metadata",
  "uploading_metadata",
] as const;

export type ImportJobRow = {
  id: number;
  work_id: number | null;
  archive_version_id: number | null;
  uploader_id: number | null;
  status: ImportJobStatus;
  source_name: string | null;
  source_size_bytes: number | null;
  file_count: number;
  excluded_file_count: number;
  excluded_size_bytes: number;
  file_policy_version: string | null;
  source_manifest_sha256: string | null;
  missing_blob_count: number;
  missing_core_pack_count: number;
  missing_blob_size_bytes: number;
  missing_core_pack_size_bytes: number;
  uploaded_blob_count: number;
  uploaded_blob_size_bytes: number;
  uploaded_core_pack_count: number;
  uploaded_core_pack_size_bytes: number;
  manifest_put_count: number;
  manifest_size_bytes: number;
  r2_put_count: number;
  preflight_duration_ms: number | null;
  upload_duration_ms: number;
  commit_duration_ms: number | null;
  failed_stage: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export async function createImportJob(
  runtime: AppRuntime,
  input: {
    uploader: ArchiveUser;
    targetWorkId: number | null;
    sourceName: string;
    sourceSizeBytes: number;
    fileCount: number;
    excludedFileCount: number;
    excludedSizeBytes: number;
    filePolicyVersion: string;
  },
): Promise<ImportJobRow> {
  if (input.targetWorkId !== null) {
    await assertWorkCanReceiveArchive(
      runtime,
      input.targetWorkId,
      input.uploader,
    );
  }

  let result: D1Result;
  try {
    result = await getD1(runtime)
      .prepare(
        `INSERT INTO import_jobs (
          work_id, uploader_id, status, source_name, source_size_bytes,
          file_count, excluded_file_count, excluded_size_bytes,
          file_policy_version, created_at, updated_at
        ) VALUES (?, ?, 'created', ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      )
      .bind(
        input.targetWorkId,
        input.uploader.id,
        input.sourceName,
        input.sourceSizeBytes,
        input.fileCount,
        input.excludedFileCount,
        input.excludedSizeBytes,
        input.filePolicyVersion,
      )
      .run();
  } catch (error) {
    if (
      input.targetWorkId !== null &&
      error instanceof Error &&
      error.message.includes("UNIQUE constraint failed")
    ) {
      throw new HttpError(409, "这款作品已有一个正在进行的新版本上传", undefined, "upload.error.concurrentVersion");
    }
    throw error;
  }

  const id = result.meta.last_row_id;
  if (!Number.isSafeInteger(id)) throw new Error("Import job was not created");
  return requiredImportJob(runtime, id);
}

export async function assertWorkCanReceiveArchive(
  runtime: AppRuntime,
  workId: number,
  user: ArchiveUser,
): Promise<{ original_title: string; status: string; audience: import("@/lib/work-visibility").WorkAudience; show_on_home: number; is_uploader: number }> {
  const row = await getD1(runtime)
    .prepare(
      `SELECT
         w.original_title,
         w.status,
         w.audience,w.show_on_home,
         EXISTS(
           SELECT 1 FROM work_uploaders wu
           WHERE wu.work_id = w.id AND wu.user_id = ?
         ) AS is_uploader
       FROM works w
       WHERE w.id = ?
       LIMIT 1`,
    )
    .bind(user.id, workId)
    .first<{
      original_title: string;
      status: string;
      audience: import("@/lib/work-visibility").WorkAudience;
      show_on_home: number;
      is_uploader: number;
    }>();

  const canAdminEdit = hasPermission(user, "work.distribution.update_any");
  if (!row || (row.status === "deleted" && !(canAdminEdit && hasPermission(user, "work.status.update_any")))) {
    throw new HttpError(404, "作品不存在", undefined, "comment.error.workMissing");
  }
  if (!canAdminEdit && !(hasPermission(user, "work.update_own") && row.is_uploader === 1)) {
    throw new HttpError(403, "无权更新这款作品", undefined, "upload.error.targetPermission");
  }
  // The commit validates the selected 2k engine and atomically replaces the download source.
  return row;
}

export async function requiredImportJob(
  runtime: AppRuntime,
  id: number,
): Promise<ImportJobRow> {
  const row = await findImportJob(runtime, id);
  if (!row) throw new Error("Import job not found");
  return row;
}

export async function findImportJob(
  runtime: AppRuntime,
  id: number,
  owner?: ArchiveUser,
): Promise<ImportJobRow | null> {
  const excludeDeleted = owner && !(hasPermission(owner, "work.distribution.update_any") && hasPermission(owner, "work.status.update_any"));
  return getD1(runtime)
    .prepare(
      `SELECT
        id, work_id, archive_version_id, uploader_id, status, source_name,
        source_size_bytes, file_count, excluded_file_count, excluded_size_bytes,
        file_policy_version, source_manifest_sha256, missing_blob_count, missing_core_pack_count,
        missing_blob_size_bytes, missing_core_pack_size_bytes,
        uploaded_blob_count, uploaded_blob_size_bytes, uploaded_core_pack_count,
        uploaded_core_pack_size_bytes, manifest_put_count, manifest_size_bytes,
        r2_put_count, preflight_duration_ms, upload_duration_ms,
        commit_duration_ms, failed_stage, error_message, created_at, updated_at,
        completed_at
       FROM import_jobs
       WHERE id = ?${owner ? " AND uploader_id=?" : ""}
         ${excludeDeleted ? "AND NOT EXISTS (SELECT 1 FROM works w WHERE w.id=import_jobs.work_id AND w.status='deleted')" : ""}`,
    )
    .bind(id, ...(owner ? [owner.id] : []))
    .first<ImportJobRow>();
}

export async function requiredOwnedImportJob(
  runtime: AppRuntime,
  id: number,
  user: ArchiveUser,
): Promise<ImportJobRow> {
  const job = await findImportJob(runtime, id, user);
  if (!job) {
    throw new HttpError(404, "Import job not found", undefined, "upload.error.jobMissing");
  }
  return job;
}

export async function resumeOwnedImportJob(
  runtime: AppRuntime,
  id: number,
  user: ArchiveUser,
): Promise<ImportJobRow> {
  const job = await requiredOwnedImportJob(runtime, id, user);
  if (RECOVERABLE_IMPORT_JOB_STATUSES.includes(job.status)) {
    await getD1(runtime)
      .prepare(
        `UPDATE import_jobs SET updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status IN ('awaiting_metadata', 'uploading_metadata')`,
      )
      .bind(id)
      .run();
    return requiredImportJob(runtime, id);
  }
  throw new HttpError(409, "上传草稿已经完成、失败、取消或过期", undefined, "upload.error.draftClosed");
}

export async function markImportJobPreflighted(
  runtime: AppRuntime,
  input: {
    id: number;
    missingBlobCount: number;
    missingCorePackCount: number;
    missingBlobSizeBytes: number;
    missingCorePackSizeBytes: number;
    durationMs: number;
  },
): Promise<void> {
  const result = await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET status = 'preflighted',
         missing_blob_count = ?, missing_core_pack_count = ?,
         missing_blob_size_bytes = ?, missing_core_pack_size_bytes = ?,
         preflight_duration_ms = ?, failed_stage = NULL, error_message = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status IN ('created', 'preflighted')`,
    )
    .bind(
      input.missingBlobCount,
      input.missingCorePackCount,
      input.missingBlobSizeBytes,
      input.missingCorePackSizeBytes,
      Math.max(0, input.durationMs),
      input.id,
    )
    .run();
  assertChanged(result, "Import job is no longer ready for preflight", "upload.error.preflightClosed");
}

export function recordImportObjectUploadStatement(
  database: D1Database,
  input: {
    id: number;
    objectKind: "blob" | "core_pack";
    sizeBytes: number;
    durationMs: number;
  },
  options: { requirePreviousChange?: boolean } = {},
): D1PreparedStatement {
  const isBlob = input.objectKind === "blob";
  return database
    .prepare(
      `UPDATE import_jobs
       SET status = CASE
           WHEN status IN ('preflighted', 'uploading_source') THEN 'uploading_source'
           ELSE 'uploading_metadata'
         END,
         uploaded_blob_count = uploaded_blob_count + ?,
         uploaded_blob_size_bytes = uploaded_blob_size_bytes + ?,
         uploaded_core_pack_count = uploaded_core_pack_count + ?,
         uploaded_core_pack_size_bytes = uploaded_core_pack_size_bytes + ?,
         r2_put_count = r2_put_count + 1,
         upload_duration_ms = upload_duration_ms + ?,
         updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND status IN ('preflighted', 'uploading_source', 'uploading_metadata')
          ${options.requirePreviousChange ? "AND changes()=1" : ""}`,
    )
    .bind(
      isBlob ? 1 : 0,
      isBlob ? input.sizeBytes : 0,
      isBlob ? 0 : 1,
      isBlob ? 0 : input.sizeBytes,
      Math.max(0, input.durationMs),
      input.id,
    );
}

export async function markImportJobSourceReady(
  runtime: AppRuntime,
  id: number,
  sourceManifestSha256: string,
): Promise<void> {
  const result = await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET status = 'awaiting_metadata', source_manifest_sha256 = ?,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status IN ('preflighted', 'uploading_source', 'awaiting_metadata', 'uploading_metadata')`,
    )
    .bind(sourceManifestSha256, id)
    .run();
  assertChanged(result, "Import job source is no longer active", "upload.error.sourceClosed");
}

export async function markImportJobMetadataReady(
  runtime: AppRuntime,
  id: number,
): Promise<void> {
  const result = await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET status = 'uploading_metadata', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status IN ('awaiting_metadata', 'uploading_metadata')`,
    )
    .bind(id)
    .run();
  assertChanged(result, "Import job metadata state can no longer be changed", "upload.error.metadataClosed");
}

export async function claimOwnedImportJobCommit(
  runtime: AppRuntime,
  id: number,
  user: ArchiveUser,
): Promise<ImportJobRow> {
  const database = getD1(runtime);
  const [jobResult, updateResult] = await database.batch([
    database
      .prepare(
        `SELECT id,work_id,archive_version_id,uploader_id,status,source_name,
          source_size_bytes,file_count,excluded_file_count,excluded_size_bytes,
          file_policy_version,source_manifest_sha256,missing_blob_count,missing_core_pack_count,
          missing_blob_size_bytes,missing_core_pack_size_bytes,
          uploaded_blob_count,uploaded_blob_size_bytes,uploaded_core_pack_count,
          uploaded_core_pack_size_bytes,manifest_put_count,manifest_size_bytes,
          r2_put_count,preflight_duration_ms,upload_duration_ms,
          commit_duration_ms,failed_stage,error_message,created_at,updated_at,
          completed_at
         FROM import_jobs WHERE id=? AND uploader_id=? LIMIT 1`,
      )
      .bind(id, user.id),
    database
      .prepare(
        `UPDATE import_jobs
         SET status='committing',updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND uploader_id=? AND status='uploading_metadata'`,
      )
      .bind(id, user.id),
  ]);
  const job = jobResult.results?.[0] as ImportJobRow | undefined;
  if (!job) throw new HttpError(404, "Import job not found", undefined, "upload.error.jobMissing");
  assertChanged(updateResult, "Import job is not ready to commit", "upload.error.notReadyToCommit");
  return { ...job, status: "committing" };
}

export async function recordImportCommitSucceeded(
  runtime: AppRuntime,
  input: {
    id: number;
    durationMs: number;
    manifestSizeBytes: number;
  },
): Promise<void> {
  await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET manifest_put_count = CASE WHEN manifest_put_count = 0 THEN 1 ELSE manifest_put_count END,
         manifest_size_bytes = ?,
         r2_put_count = r2_put_count + CASE WHEN manifest_put_count = 0 THEN 1 ELSE 0 END,
         commit_duration_ms = ?, failed_stage = NULL, error_message = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'completed'`,
    )
    .bind(input.manifestSizeBytes, Math.max(0, input.durationMs), input.id)
    .run();
}

export async function markImportJobFailed(
  runtime: AppRuntime,
  id: number,
  message: string,
  failedStage: string | null = null,
): Promise<void> {
  const result = await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET status = 'failed', error_message = ?, failed_stage = ?,
         updated_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND status IN (
            'created', 'preflighted', 'uploading_source', 'awaiting_metadata',
            'uploading_metadata'
          )`,
    )
    .bind(message.slice(0, 1000), failedStage, id)
    .run();
  assertChanged(result, "Import job can no longer be marked as failed", "upload.error.failureClosed");
}

export async function markImportJobCommitFailed(
  runtime: AppRuntime,
  id: number,
  message: string,
): Promise<void> {
  const result = await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET status = 'failed', error_message = ?, failed_stage = 'commit',
         updated_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'committing'`,
    )
    .bind(message.slice(0, 1000), id)
    .run();
  assertChanged(result, "Import job commit is no longer active", "upload.error.commitClosed");
}

export async function markImportJobCanceled(
  runtime: AppRuntime,
  id: number,
): Promise<void> {
  const result = await getD1(runtime)
    .prepare(
      `UPDATE import_jobs
       SET status = 'canceled', updated_at = CURRENT_TIMESTAMP,
         completed_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND status IN (
           'created', 'preflighted', 'uploading_source', 'awaiting_metadata',
           'uploading_metadata'
         )`,
    )
    .bind(id)
    .run();
  assertChanged(result, "Import job can no longer be canceled", "upload.error.cancelClosed");
}

export function parseImportJobId(value: string): number {
  return parsePositiveId(value, "import job id");
}

function assertChanged(result: D1Result, message: string, messageKey: MessageKey): void {
  if ((result.meta.changes ?? 0) === 0) throw new HttpError(409, message, undefined, messageKey);
}
import { parsePositiveId } from "@/app/.server/http/request";
