import type { AppRuntime } from "@/app/.server/runtime";
import { toyNetplayOrigin } from "@/lib/archive/netplay-ingress";
import { sha256Hex } from "@/lib/sha256";
import { assertAvatarPng } from "./avatar";

function portraitKey(hash: string) {
  return `toy/avatars/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.png`;
}

export async function storeToyPortrait(runtime: AppRuntime, png: ArrayBuffer, previous?: string | null) {
  assertAvatarPng(png);
  const hash = await sha256Hex(png);
  if (hash !== previous) await runtime.env.ARCHIVE_BUCKET.put(portraitKey(hash), png, {
    onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "image/png", cacheControl: "no-store" },
  });
  return hash;
}

function referenced(runtime: AppRuntime, hash: string) {
  return runtime.db.prepare("SELECT 1 FROM toy_user_profiles WHERE avatar_sha256=? LIMIT 1").bind(hash).first();
}

export async function removeUnusedToyPortrait(runtime: AppRuntime, hash: string) {
  if (!await referenced(runtime, hash)) await runtime.env.ARCHIVE_BUCKET.delete(portraitKey(hash));
}

export async function readToyPortrait(runtime: AppRuntime, hash: string) {
  const headers = { "Access-Control-Allow-Origin": toyNetplayOrigin, "Cache-Control": "no-store",
    "Content-Type": "image/png", "X-Content-Type-Options": "nosniff" };
  if (!/^[a-f0-9]{64}$/.test(hash) || !await referenced(runtime, hash))
    return new Response(null, { status: 404, headers });
  const object = await runtime.env.ARCHIVE_BUCKET.get(portraitKey(hash));
  return new Response(object?.body, { status: object ? 200 : 404, headers });
}
