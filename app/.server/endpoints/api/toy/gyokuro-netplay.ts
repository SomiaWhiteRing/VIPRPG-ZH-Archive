import { Buffer } from "node:buffer";
import { assertAuthSourceRateLimit } from "@/app/.server/auth/rate-limit";
import { hashSessionToken, isSessionToken } from "@/app/.server/auth/session-token";
import { toArrayBuffer } from "@/app/.server/crypto/encoding";
import { readToyNetplay } from "@/app/.server/resources/web-play";
import { getPublishedArchiveDownloadRecord } from "@/app/.server/db/archive-downloads";
import { readNetplayReplayResponse } from "@/app/.server/endpoints/api/account/netplay-replays/route";
import { GET as readMediaBlob } from "@/app/.server/endpoints/api/media/blobs/[sha256]/route";
import { POST as uploadNetplayRecording } from "@/app/.server/endpoints/api/netplay-recordings/upload/route";
import { readJsonObject } from "@/app/.server/http/request";
import type { AppRuntime } from "@/app/.server/runtime";
import { removeUnusedToyPortrait, storeToyPortrait } from "@/app/.server/storage/toy-avatar";
import { toyNetplayOrigin } from "@/lib/archive/netplay-ingress";
import { HttpError, json, jsonError } from "@/lib/http";

export async function readToyGyokuroAvatar(runtime: AppRuntime, request: Request, sha256: string) {
  if (!runtime.env.TOY_NETPLAY_WORK_ID || !runtime.env.NETPLAY_HK_IDENTITY_KEY)
    return new Response(null, { status: 404 });
  if (request.headers.get("Origin") !== toyNetplayOrigin) return new Response(null, { status: 403 });
  const response = await readMediaBlob(runtime, request, { params: { sha256 } });
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", toyNetplayOrigin);
  headers.append("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}

export async function handleToyGyokuroNetplay(runtime: AppRuntime, request: Request, upload = false) {
  const workId = Number(runtime.env.TOY_NETPLAY_WORK_ID);
  if (!Number.isSafeInteger(workId) || workId <= 0 || !runtime.env.NETPLAY_HK_IDENTITY_KEY) {
    return new Response(null, { status: 404 });
  }
  if (request.headers.get("Origin") !== toyNetplayOrigin) return new Response(null, { status: 403 });
  const headers = {
    "Access-Control-Allow-Origin": toyNetplayOrigin,
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {
      ...headers,
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": upload ? "Content-Type, X-Netplay-Recording-Grant" : "Content-Type, Authorization",
    } });
  }

  let response: Response;
  try {
    response = upload ? await uploadNetplayRecording(runtime, request) : await handleToyRequest(runtime, request, workId);
  } catch (error) {
    response = jsonError("请求失败", error);
  }
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

async function handleToyRequest(runtime: AppRuntime, request: Request, workId: number) {
  const authorization = request.headers.get("Authorization");
  const token = authorization?.match(/^Bearer (\S+)$/)?.[1] ?? null;
  if (authorization && !isSessionToken(token)) return new Response(null, { status: 401 });
  // A 192×192 PNG and its base64 transport fit within this bound.
  const input = await readJsonObject(request, "Invalid Toy netplay request", { maximumBytes: 256 * 1024 });
  // This credential comes from Bilibili's per-player cloud storage. Guests can omit it.
  const externalId = token ? `toy-gyokuro:${await hashSessionToken(token)}` : null;
  const playerQuery = externalId ? runtime.db.prepare(`
    SELECT u.id,u.status,p.avatar_sha256 AS avatar,p.open_id_hash AS openIdHash,p.revoked_at AS revoked
    FROM users u LEFT JOIN toy_user_profiles p ON p.user_id=u.id WHERE u.external_auth_id=?`
  ).bind(externalId) : null;
  type Player = { id: number; status: string; avatar: string | null; openIdHash: string | null; revoked: string | null };
  let player = await playerQuery?.first<Player>();
  if (player && player.status !== "active") return new Response(null, { status: 401 });
  if (input.operation !== "session" && input.operation !== "revoke") {
    if (token && !player) return new Response(null, { status: 401 });
    return readNetplayReplayResponse(runtime, { ...input, workId }, player?.id ?? null);
  }
  const revoke = input.operation === "revoke";
  if (revoke) {
    if (!player) return new Response(null, { status: 401 });
    await runtime.db.batch([
      runtime.db.prepare(`UPDATE toy_user_profiles SET nickname=NULL,open_id_hash=NULL,avatar_sha256=NULL,
        authorized_at=NULL,revoked_at=CURRENT_TIMESTAMP,last_seen_at=CURRENT_TIMESTAMP WHERE user_id=?`).bind(player.id),
      runtime.db.prepare("UPDATE netplay_match_seats SET display_name='B站玩家' WHERE user_id=?").bind(player.id),
    ]);
    if (player.avatar) await removeUnusedToyPortrait(runtime, player.avatar);
  }
  const current = await runtime.db.prepare(
    "SELECT id FROM archive_versions WHERE work_id = ? AND is_current = 1 AND status = 'published' AND purged_at IS NULL",
  ).bind(workId).first<{ id: number }>();
  const record = current ? await getPublishedArchiveDownloadRecord(runtime, current.id, true) : null;
  if (!record?.netplayCapable) return new Response(null, { status: 404 });
  if (input.archiveVersionId !== record.id) return new Response(null, { status: 409 });
  let displayName = "", avatarBlobSha256: string | null = null;
  if (playerQuery && !revoke) {
    const { nickname, avatarPng, avatarHash, toyOpenId } = input;
    const authorized = nickname !== undefined && (!player?.revoked || input.authorize === true);
    let openIdHash: string | null = null;
    if (authorized) {
      if (typeof nickname !== "string" || !nickname.trim() || [...nickname].length > 32 || /\p{Cc}/u.test(nickname) ||
          (avatarPng !== undefined && (typeof avatarPng !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(avatarPng))) ||
          (toyOpenId !== undefined && (typeof toyOpenId !== "string" || !toyOpenId || toyOpenId.length > 256))) {
        throw new HttpError(400, "Invalid Toy player profile");
      }
      // OpenID is scoped metadata, never a credential or a reason to merge two accounts.
      openIdHash = toyOpenId ? await hashSessionToken(`gyokuro:${toyOpenId}`) : null;
      if (openIdHash && player?.openIdHash && player.openIdHash !== openIdHash)
        throw new HttpError(409, "Toy profile does not match this credential");
      if (!avatarPng && avatarHash && avatarHash !== player?.avatar) return json({ needsAvatar: true });
    }
    if (!player) await assertAuthSourceRateLimit(runtime, "gyokuro-toy-register");
    if (authorized && typeof nickname === "string") {
      displayName = nickname.trim();
      if (typeof avatarPng === "string") {
        avatarBlobSha256 = await storeToyPortrait(runtime, toArrayBuffer(Buffer.from(avatarPng, "base64")), player?.avatar);
      } else {
        avatarBlobSha256 = player?.avatar ?? null;
      }
    }
    if (!player) {
      const accountName = `B站玩家 ${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await runtime.db.prepare(`INSERT INTO users (external_auth_id,display_name,status,receive_private_messages,timeline_enabled)
        VALUES (?,?,'active',0,0) ON CONFLICT(external_auth_id) DO NOTHING`).bind(externalId,accountName).run();
      player = await playerQuery.first<Player>();
    }
    if (player?.status !== "active") return new Response(null, { status: 401 });
    await runtime.db.prepare(`INSERT INTO toy_user_profiles(user_id,toy_id,open_id_hash,nickname,avatar_sha256,authorized_at)
      VALUES (?,'gyokuro',?,?,?,CASE WHEN ? IS NOT NULL THEN CURRENT_TIMESTAMP END)
      ON CONFLICT(user_id) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,
        open_id_hash=COALESCE(excluded.open_id_hash,open_id_hash),
        nickname=COALESCE(excluded.nickname,nickname),avatar_sha256=COALESCE(excluded.avatar_sha256,avatar_sha256),
        authorized_at=COALESCE(excluded.authorized_at,authorized_at),
        revoked_at=CASE WHEN excluded.nickname IS NULL THEN revoked_at END`)
      .bind(player.id,openIdHash,displayName || null,avatarBlobSha256,displayName || null).run();
    if (authorized && player.avatar && player.avatar !== avatarBlobSha256)
      await removeUnusedToyPortrait(runtime, player.avatar);
  }
  const identity = { id: player?.id ?? null, displayName, avatarBlobSha256, toy: true };
  const { netplayEndpoint, netplaySpaces } = await readToyNetplay(runtime, record, identity);
  if (!netplayEndpoint?.includes("/identity/")) return new Response(null, { status: 503 });
  return json({ workId, netplayEndpoint, netplaySpaces, authorized: Boolean(displayName) });
}
