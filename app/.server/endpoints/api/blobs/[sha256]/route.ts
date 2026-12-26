import { sha256Hex, timingSafeEqualString } from "@/lib/sha256";
import {
  prepareObjectUpload,
  recordUploadedBlob,
} from "@/app/.server/db/archive-objects";
import { readContentType } from "@/app/.server/http/request";
import type { AppRuntime } from "@/app/.server/runtime";
import { putBlob } from "@/app/.server/storage/archive-bucket";
import {
  assertCharacterFaceSheetPng,
  readCharacterFaceSheet,
  registerUserCharacterFaceSheets,
} from "@/app/.server/storage/character-portraits";
import { json, jsonError } from "@/lib/http";

type RouteContext = {
  params: {
    sha256: string;
  };
};

export async function PUT(
  runtime: AppRuntime,
  request: Request,
  context: RouteContext,
) {
  const startedAt = Date.now();
  try {
    const upload = await prepareObjectUpload(runtime, request, "blob", context.params.sha256);
    if ("response" in upload) return upload.response;
    const { sha256, importJobId, exists } = upload;

    const isFaceSheetUpload = request.headers.get("x-character-face-sheet") === "1";
    if (exists && !isFaceSheetUpload) {
      return json({
        ok: true,
        status: "exists",
        sha256,
      });
    }
    const body = await request.arrayBuffer();
    const actualSha256 = await sha256Hex(body);

    if (!timingSafeEqualString(actualSha256, sha256)) {
      return json(
        {
          ok: false,
          error: "SHA-256 mismatch",
          expected: sha256,
          actual: actualSha256,
        },
        { status: 400 },
      );
    }

    const contentTypeHint = readContentType(request);
    let faceSheet = null;
    if (isFaceSheetUpload) {
      readCharacterFaceSheet(new File([body], "脸图素材表", { type: contentTypeHint }));
      faceSheet = { sha256, ...assertCharacterFaceSheetPng(body) };
    }
    if (!exists) {
      await putBlob(runtime, sha256, body, body.byteLength, contentTypeHint);
      await recordUploadedBlob(runtime, {
        sha256,
        sizeBytes: body.byteLength,
        contentTypeHint,
        observedExt: null,
        importJobId,
        durationMs: Date.now() - startedAt,
      });
    }
    if (faceSheet) {
      // Verify the bytes even when deduplication skips the object write. Knowing
      // a public hash alone must not grant permission to rebind its face sheet.
      await registerUserCharacterFaceSheets(runtime, [faceSheet], upload.userId);
    }

    return json(
      {
        ok: true,
        status: exists ? "exists" : "uploaded",
        sha256,
        sizeBytes: body.byteLength,
      },
      { status: exists ? 200 : 201 },
    );
  } catch (error) {
    return jsonError("Blob upload failed", error);
  }
}
