import { normalizeSha256 } from "@/lib/sha256";
import { getD1 } from "@/app/.server/db/d1";
import type { AppRuntime } from "@/app/.server/runtime";
import { getBlob } from "@/app/.server/storage/archive-bucket";
import { storeWorkImages } from "@/app/.server/storage/work-images";
import { HttpError } from "@/lib/http";

const MAX_CHARACTER_FACE_SHEET_BYTES = 256 * 1024;
const CHARACTER_PORTRAIT_CELL_SIZE = 48;
const MAX_CHARACTER_FACE_SHEET_WIDTH = 192;

export type CharacterFaceSheetObject = {
  sha256: string;
  width: number;
  height: number;
};

export function readCharacterFaceSheet(
  value: FormDataEntryValue | null,
  field = "脸图素材表",
): File {
  const values = { name: field, kind: field === "脸图素材表" ? "sheet" : "file" };
  if (!(value instanceof File) || value.size <= 0) {
    throw new HttpError(400, `${field}必须是 PNG 文件`, undefined, "upload.faces.error.png", values);
  }
  if (value.type.toLowerCase() !== "image/png") {
    throw new HttpError(415, `${field}只支持 PNG 文件`, undefined, "upload.faces.error.png", values);
  }
  if (value.size > MAX_CHARACTER_FACE_SHEET_BYTES) {
    throw new HttpError(413, `${field}不能超过 256 KiB`, undefined, "upload.faces.error.size", values);
  }
  return value;
}

export async function storeCharacterFaceSheets(
  runtime: AppRuntime,
  files: File[],
): Promise<CharacterFaceSheetObject[]> {
  const dimensions: Array<{ width: number; height: number }> = [];
  const hashes = await storeWorkImages(runtime, files, (body, file) => {
    dimensions.push(assertCharacterFaceSheetPng(body, file.name || "脸图素材表"));
    return "image/png";
  });
  return hashes.map((sha256, index) => ({
    sha256,
    width: dimensions[index].width,
    height: dimensions[index].height,
  }));
}

export async function registerUserCharacterFaceSheets(
  runtime: AppRuntime,
  sheets: CharacterFaceSheetObject[],
  userId: number,
): Promise<void> {
  const values = [...new Map(sheets.map((sheet) => [sheet.sha256, sheet])).values()];
  if (!values.length) return;
  const database = getD1(runtime);
  await database.batch(
    values.flatMap((sheet) => [
      database
        .prepare(
          `INSERT OR IGNORE INTO face_sheets(
             blob_sha256,width_px,height_px,source_kind,library_status,created_by_user_id
           ) VALUES(?,?,?,'user_upload','pending',?)`,
        )
        .bind(sheet.sha256, sheet.width, sheet.height, userId),
      database
        .prepare(
          `INSERT OR IGNORE INTO face_sheet_uploaders(face_sheet_id,user_id)
           SELECT id,? FROM face_sheets WHERE blob_sha256=?`,
        )
        .bind(userId, sheet.sha256),
    ]),
  );
}

export async function ensureCharacterFaceSheets(
  runtime: AppRuntime,
  values: string[],
  userId: number,
): Promise<string[]> {
  const hashes = [...new Set(values.map(normalizeSha256))];
  const sheets = await readNewCharacterFaceSheets(runtime, hashes);
  await registerUserCharacterFaceSheets(runtime, sheets, userId);
  return hashes;
}

export async function readNewCharacterFaceSheets(
  runtime: AppRuntime,
  hashes: string[],
  inspectImage?: (body: ArrayBuffer) => unknown,
): Promise<CharacterFaceSheetObject[]> {
  if (!hashes.length) return [];
  const { results: rows } = await getD1(runtime)
    .prepare(
      `SELECT h.value AS sha256,b.size_bytes,b.content_type_hint FROM json_each(?) h
       LEFT JOIN blobs b ON b.sha256=h.value AND b.status='active'
       WHERE NOT EXISTS(SELECT 1 FROM face_sheets f WHERE f.blob_sha256=h.value)`,
    )
    .bind(JSON.stringify(hashes))
    .all<{ sha256: string; size_bytes: number | null; content_type_hint: string | null }>();
  const results: CharacterFaceSheetObject[] = [];
  for (const row of rows) {
    const hash = row.sha256;
    if (
      row.size_bytes === null ||
      row.content_type_hint?.toLowerCase() !== "image/png" ||
      row.size_bytes <= 0 ||
      row.size_bytes > MAX_CHARACTER_FACE_SHEET_BYTES
    ) {
      throw new HttpError(
        400,
        "脸图素材表必须是宽 48 至 192 像素、宽高均为 48 倍数的 PNG 文件",
        undefined,
        "upload.faces.error.dimensions",
        { name: "脸图素材表", kind: "sheet" },
      );
    }
    const object = await getBlob(runtime, hash);
    if (!object) throw new HttpError(409, "脸图素材表文件缺失，请重新上传", undefined, "upload.faces.error.missing");
    if (object.size > MAX_CHARACTER_FACE_SHEET_BYTES) {
      await object.body.cancel();
      throw new HttpError(413, "脸图素材表不能超过 256 KiB", undefined, "upload.faces.error.size", { name: "脸图素材表", kind: "sheet" });
    }
    const body = await object.arrayBuffer();
    const dimensions = assertCharacterFaceSheetPng(body, "脸图素材表");
    inspectImage?.(body);
    results.push({ sha256: hash, ...dimensions });
  }
  return results;
}

export function assertCharacterFaceSheetPng(
  buffer: ArrayBuffer,
  field = "脸图素材表",
): { width: number; height: number } {
  const values = { name: field, kind: field === "脸图素材表" ? "sheet" : "file" };
  if (buffer.byteLength > MAX_CHARACTER_FACE_SHEET_BYTES) {
    throw new HttpError(413, `${field}不能超过 256 KiB`, undefined, "upload.faces.error.size", values);
  }
  if (buffer.byteLength < 24) throw new HttpError(400, `${field}文件不完整`, undefined, "upload.faces.error.incomplete", values);
  const bytes = new Uint8Array(buffer);
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((value, index) => bytes[index] === value)) {
    throw new HttpError(400, `${field}的 PNG 签名不正确`, undefined, "upload.faces.error.signature", values);
  }
  if (String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR") {
    throw new HttpError(400, `${field}缺少 PNG 尺寸信息`, undefined, "upload.faces.error.dimensionsMissing", values);
  }
  const view = new DataView(buffer);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (
    width < CHARACTER_PORTRAIT_CELL_SIZE ||
    height < CHARACTER_PORTRAIT_CELL_SIZE ||
    width > MAX_CHARACTER_FACE_SHEET_WIDTH ||
    width % CHARACTER_PORTRAIT_CELL_SIZE !== 0 ||
    height % CHARACTER_PORTRAIT_CELL_SIZE !== 0
  ) {
    throw new HttpError(
      400,
      `${field}宽度必须为 48 至 192 像素，且宽高均为 48 的倍数`,
      undefined,
      "upload.faces.error.dimensions",
      values,
    );
  }
  return { width, height };
}
