import { chunkArray } from "@/app/.server/db/chunks";
import { getD1 } from "@/app/.server/db/d1";
import { parseImportJobId, recordImportObjectUploadStatement } from "@/app/.server/db/import-jobs";
import { requireSessionData } from "../auth/guards";
import { permissionDenied } from "../auth/authorize";
import { userPermissionSql } from "../auth/permission-sql";
import { normalizeSha256 } from "@/lib/sha256";
import type { AppRuntime } from "@/app/.server/runtime";
import { HttpError } from "@/lib/http";

export type ExistingObjectSet = {
  blobs: Set<string>;
  corePacks: Set<string>;
};

type BlobRecordInput = {
  sha256: string;
  sizeBytes: number;
  contentTypeHint: string | null;
  observedExt: string | null;
};

type CorePackRecordInput = {
  sha256: string;
  sizeBytes: number;
  uncompressedSizeBytes: number;
  fileCount: number;
};

export async function prepareObjectUpload(
  runtime: AppRuntime,
  request: Request,
  kind: "blob" | "core_pack",
  rawSha256: string,
) {
  const table = kind === "blob" ? "blobs" : "core_packs";
  const rawJobId = new URL(request.url).searchParams.get("import_job_id");
  const auth = await requireSessionData<{
    allowed: number; import_status: string | null; object_status: string | null;
  }>(runtime, request, `
    ${userPermissionSql("viewer.id", "storage_object.upload")} AS allowed,
    (SELECT status FROM import_jobs WHERE id=?2 AND uploader_id=viewer.id) AS import_status,
    (SELECT status FROM ${table} WHERE sha256=lower(?3)) AS object_status`,
    rawJobId, rawSha256.trim());
  if ("response" in auth) return auth;
  const { allowed, import_status, object_status } = auth.data;
  if (!allowed) return permissionDenied();

  // Keep the same authentication and validation order, including retries.
  const sha256 = normalizeSha256(rawSha256);
  if (!rawJobId) throw new HttpError(400, "import_job_id is required", undefined, "upload.error.importJobRequired");
  const importJobId = parseImportJobId(rawJobId);
  if (!import_status) throw new HttpError(404, "Import job not found", undefined, "upload.error.jobMissing");
  if (!["preflighted", "uploading_source", "uploading_metadata"].includes(import_status)) {
    throw new HttpError(409, "Import job does not accept object uploads", undefined, "upload.error.objectUploadClosed");
  }
  if (object_status === "purging") throwObjectPurging(kind);
  return { sha256, importJobId, userId: auth.userId, exists: object_status === "active" };
}

export async function assertObjectUploadAllowed(
  runtime: AppRuntime,
  input: {
    kind: "blob" | "core_pack";
    sha256: string;
  },
): Promise<void> {
  const table = input.kind === "blob" ? "blobs" : "core_packs";
  const row = await getD1(runtime)
    .prepare(`SELECT status FROM ${table} WHERE sha256 = ? LIMIT 1`)
    .bind(input.sha256)
    .first<{ status: string }>();

  if (row?.status === "purging") {
    throwObjectPurging(input.kind);
  }
}

// Bound the JSON payload while keeping small lookups on the direct index path.
export const OBJECT_LOOKUP_BATCH = 1024;

export function objectLookups(
  db: D1Database,
  kind: "blob" | "core_pack",
  hashes: readonly string[],
  fields: "hash" | "status" | "ledger",
) {
  const table = kind === "blob" ? "blobs" : "core_packs";
  const columns = fields === "status" ? "o.sha256,o.status" : fields === "hash" ? "o.sha256"
    : kind === "blob" ? "o.sha256,o.size_bytes" : "o.id,o.sha256,o.size_bytes,o.uncompressed_size_bytes,o.file_count";
  const active = fields === "status" ? "" : " AND o.status='active'";
  return chunkArray([...new Set(hashes)], OBJECT_LOOKUP_BATCH).map(chunk => {
    // Drive the index probes from the JSON input. IN (SELECT ...) builds and
    // scans another intermediate set even though the hashes are already unique.
    const statement = chunk.length <= 100
      ? db.prepare(`SELECT ${columns} FROM ${table} o WHERE o.sha256 IN (${chunk.map(() => "?").join(",")})${active}`)
        .bind(...chunk)
      : db.prepare(`SELECT ${columns} FROM json_each(?) h CROSS JOIN ${table} o ON o.sha256=h.value${active}`)
        .bind(JSON.stringify(chunk));
    return { kind, statement };
  });
}

export async function findExistingObjects(
  runtime: AppRuntime,
  input: {
    blobSha256: string[];
    corePackSha256: string[];
  },
): Promise<ExistingObjectSet> {
  const database = getD1(runtime);
  const queries = [
    ...objectLookups(database, "blob", input.blobSha256, "hash"),
    ...objectLookups(database, "core_pack", input.corePackSha256, "hash"),
  ];
  const existing: ExistingObjectSet = {
    blobs: new Set(),
    corePacks: new Set(),
  };
  if (!queries.length) return existing;
  const results = await database.batch(queries.map((query) => query.statement));
  results.forEach((result, index) => {
    const target =
      queries[index].kind === "blob" ? existing.blobs : existing.corePacks;
    for (const row of (result.results ?? []) as Array<{ sha256: string }>)
      target.add(row.sha256);
  });
  return existing;
}

export async function insertBlobRecord(
  runtime: AppRuntime,
  input: BlobRecordInput,
): Promise<void> {
  const database = getD1(runtime);
  assertObjectRecordChanged(
    await blobRecordStatement(database, input).run(),
    "blob",
  );
}

export async function insertBlobRecords(
  runtime: AppRuntime,
  inputs: BlobRecordInput[],
): Promise<void> {
  if (inputs.length === 0) return;
  const database = getD1(runtime);
  const results = await database.batch(
    inputs.map((input) => blobRecordStatement(database, input)),
  );
  for (const result of results) assertObjectRecordChanged(result, "blob");
}

export async function recordUploadedBlob(
  runtime: AppRuntime,
  input: BlobRecordInput & {
    importJobId: number;
    durationMs: number;
  },
): Promise<void> {
  const database = getD1(runtime);
  const results = await database.batch([
    blobRecordStatement(database, input),
    recordImportObjectUploadStatement(
      database,
      {
        id: input.importJobId,
        objectKind: "blob",
        sizeBytes: input.sizeBytes,
        durationMs: input.durationMs,
      },
      { requirePreviousChange: true },
    ),
  ]);
  assertObjectRecordChanged(results[0], "blob");
  assertImportJobUploadChanged(results[1]);
}

export async function recordUploadedCorePack(
  runtime: AppRuntime,
  input: CorePackRecordInput & {
    importJobId: number;
    durationMs: number;
  },
): Promise<void> {
  const database = getD1(runtime);
  const results = await database.batch([
    corePackRecordStatement(database, input),
    recordImportObjectUploadStatement(
      database,
      {
        id: input.importJobId,
        objectKind: "core_pack",
        sizeBytes: input.sizeBytes,
        durationMs: input.durationMs,
      },
      { requirePreviousChange: true },
    ),
  ]);
  assertObjectRecordChanged(results[0], "core_pack");
  assertImportJobUploadChanged(results[1]);
}

export async function findObjectStatuses(
  runtime: AppRuntime,
  kind: "blob" | "core_pack",
  hashes: string[],
): Promise<Map<string, string>> {
  if (!hashes.length) return new Map();
  const database = getD1(runtime);
  const statements = objectLookups(database, kind, hashes, "status").map(query => query.statement);
  const results = await database.batch<{ sha256: string; status: string }>(
    statements,
  );
  const statuses = new Map<string, string>();
  for (const result of results) {
    for (const row of result.results ?? [])
      statuses.set(row.sha256, row.status);
  }
  return statuses;
}

function blobRecordStatement(
  database: D1Database,
  input: BlobRecordInput,
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO blobs (
        sha256,
        size_bytes,
        content_type_hint,
        observed_ext,
        verified_at,
        status
      ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 'active')
      ON CONFLICT(sha256) DO UPDATE SET
        size_bytes = excluded.size_bytes,
        content_type_hint = excluded.content_type_hint,
        observed_ext = excluded.observed_ext,
        verified_at = CURRENT_TIMESTAMP,
        created_at = CASE WHEN blobs.status = 'purged' THEN CURRENT_TIMESTAMP ELSE blobs.created_at END,
        status = 'active'
      WHERE blobs.status IN ('active', 'purged')`,
    )
    .bind(
      input.sha256,
      input.sizeBytes,
      input.contentTypeHint,
      input.observedExt,
    );
}

function corePackRecordStatement(
  database: D1Database,
  input: CorePackRecordInput,
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO core_packs (
        sha256,
        size_bytes,
        uncompressed_size_bytes,
        file_count,
        verified_at,
        status
      ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 'active')
      ON CONFLICT(sha256) DO UPDATE SET
        size_bytes = excluded.size_bytes,
        uncompressed_size_bytes = excluded.uncompressed_size_bytes,
        file_count = excluded.file_count,
        verified_at = CURRENT_TIMESTAMP,
        created_at = CASE WHEN core_packs.status = 'purged' THEN CURRENT_TIMESTAMP ELSE core_packs.created_at END,
        status = 'active'
      WHERE core_packs.status IN ('active', 'purged')`,
    )
    .bind(
      input.sha256,
      input.sizeBytes,
      input.uncompressedSizeBytes,
      input.fileCount,
    );
}

function assertObjectRecordChanged(
  result: D1Result,
  kind: "blob" | "core_pack",
): void {
  if ((result.meta.changes ?? 0) === 0) throwObjectPurging(kind);
}

function assertImportJobUploadChanged(result: D1Result): void {
  if ((result.meta.changes ?? 0) === 0) {
    throw new HttpError(409, "Import job does not accept object uploads", undefined, "upload.error.objectUploadClosed");
  }
}

function throwObjectPurging(kind: "blob" | "core_pack"): never {
  throw new HttpError(
    409,
    `${kind === "blob" ? "Blob" : "Core pack"} is being garbage-collected; retry the upload`,
    undefined,
    "upload.error.objectPurging",
    { kind },
  );
}
