import { readJsonObject } from "@/app/.server/http/request";
import { requirePermission } from "@/app/.server/auth/authorize";
import { normalizeSha256 } from "@/lib/sha256";
import { findExistingObjects } from "@/app/.server/db/archive-objects";
import {
  markImportJobFailed,
  markImportJobPreflighted,
  parseImportJobId,
  requiredOwnedImportJob,
} from "@/app/.server/db/import-jobs";
import type { AppRuntime } from "@/app/.server/runtime";
import { HttpError, json, jsonError } from "@/lib/http";

type RouteContext = {
  params: {
    importJobId: string;
  };
};

export async function POST(
  runtime: AppRuntime,
  request: Request,
  context: RouteContext,
) {
  const auth = await requirePermission(
    runtime,
    request,
    "import_job.preflight_own",
  );

  if ("response" in auth) {
    return auth.response;
  }

  const startedAt = Date.now();
  let parsedImportJobId: number | null = null;
  let authorizedForJob = false;

  try {
    const { importJobId } = await context.params;
    parsedImportJobId = parseImportJobId(importJobId);
    const job = await requiredOwnedImportJob(
      runtime,
      parsedImportJobId,
      auth.user,
    );
    authorizedForJob = true;

    let payload: Record<string, unknown>;
    try {
      payload = await readJsonObject(request, "请求必须为 JSON 对象");
    } catch {
      throw new HttpError(400, "Invalid JSON body", undefined, "request.invalidJson");
    }
    const blobObjects = normalizeHashInputs(payload.blobs, "blobs");
    const corePackObjects = normalizeHashInputs(payload.corePacks, "corePacks");
    const blobSha256 = blobObjects.map((item) => item.sha256);
    const corePackSha256 = corePackObjects.map((item) => item.sha256);
    const existing = await findExistingObjects(runtime, {
      blobSha256,
      corePackSha256,
    });
    const blobSummary = summarize(blobObjects, existing.blobs);
    const corePackSummary = summarize(corePackObjects, existing.corePacks);

    await markImportJobPreflighted(runtime, {
      id: job.id,
      missingBlobCount: blobSummary.missingCount,
      missingCorePackCount: corePackSummary.missingCount,
      missingBlobSizeBytes: blobSummary.missingSizeBytes,
      missingCorePackSizeBytes: corePackSummary.missingSizeBytes,
      durationMs: Date.now() - startedAt,
    });

    return json({
      ok: true,
      importJobId: job.id,
      blobs: blobSummary,
      corePacks: corePackSummary,
    });
  } catch (error) {
    if (parsedImportJobId !== null && authorizedForJob) {
      await markImportJobFailed(
        runtime,
        parsedImportJobId,
        error instanceof Error ? error.message : "Unknown error",
        "preflight",
      ).catch(() => undefined);
    }

    return jsonError("Import preflight failed", error);
  }
}

function normalizeHashInputs(values: unknown = [], field: string): Array<{
  sha256: string;
  sizeBytes: number;
}> {
  if (!Array.isArray(values))
    throw new HttpError(400, `${field} must be an array`, undefined, "upload.error.expectedArray", { field });
  const result = new Map<string, number>();

  for (const value of values) {
    const rawSha256 = typeof value === "string" ? value : value?.sha256;
    if (typeof rawSha256 !== "string") {
      throw new HttpError(400, "Invalid object reference", undefined, "upload.error.objectReference");
    }
    let sha256: string;
    try {
      sha256 = normalizeSha256(rawSha256);
    } catch {
      throw new HttpError(400, "Invalid SHA-256", undefined, "upload.error.invalidHash");
    }
    const sizeBytes =
      typeof value === "string" ? 0 : readNonNegativeInteger(value.sizeBytes);

    result.set(sha256, Math.max(result.get(sha256) ?? 0, sizeBytes));
  }

  return [...result.entries()].map(([sha256, sizeBytes]) => ({
    sha256,
    sizeBytes,
  }));
}

function summarize(
  all: Array<{
    sha256: string;
    sizeBytes: number;
  }>,
  existing: Set<string>,
) {
  const existingItems = all.filter((item) => existing.has(item.sha256));
  const missingItems = all.filter((item) => !existing.has(item.sha256));

  return {
    total: all.length,
    existing: existingItems.map((item) => item.sha256),
    missing: missingItems.map((item) => item.sha256),
    existingCount: existingItems.length,
    missingCount: missingItems.length,
    existingSizeBytes: existingItems.reduce(
      (sum, item) => sum + item.sizeBytes,
      0,
    ),
    missingSizeBytes: missingItems.reduce(
      (sum, item) => sum + item.sizeBytes,
      0,
    ),
  };
}

function readNonNegativeInteger(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, "Invalid object size", undefined, "upload.error.objectSize");
  }
  return value;
}
