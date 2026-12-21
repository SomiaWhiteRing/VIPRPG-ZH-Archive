import { getCurrentUser } from "@/app/.server/auth/current-user";
import { assertSameOrigin, SameOriginError } from "@/app/.server/auth/origin";
import { getNetplayReplay, listNetplayReplays, readNetplayReplay, REPLAY_SUMMARY_PAGES, setNetplayReplayFavorite } from "@/app/.server/db/netplay-replays";
import { loadNetplayArchiveConfig } from "@/app/.server/db/netplay-spaces";
import { workReadCondition } from "@/app/.server/db/work-visibility";
import { readJsonObject } from "@/app/.server/http/request";
import type { AppRuntime } from "@/app/.server/runtime";
import { isAdministrator } from "@/lib/authz/roles";
import { productionNetplaySiteOrigin, productionNetplayHongKongOrigin, stagingNetplayHongKongOrigin } from "@/lib/archive/netplay-ingress";
import { json } from "@/lib/http";
import { requestJsonValue } from "@/lib/ui/api-response";
import type { ArchiveUser } from "@/lib/dto/db/user-access";

export async function POST(runtime: AppRuntime, request: Request) {
  try { assertSameOrigin(runtime, request); }
  catch (error) {
    if (!(error instanceof SameOriginError)) throw error;
    return new Response(null, { status: 403 });
  }
  const user = await getCurrentUser(runtime);
  const input = await readJsonObject(
    request, "Invalid replay request", { maximumBytes: 2048 },
  );
  return readNetplayReplayResponse(runtime, input, user?.id ?? null, user);
}

export async function readNetplayReplayResponse(
  runtime: AppRuntime,
  input: Record<string, unknown>,
  accountId: number | null,
  user: ArchiveUser | null = null,
) {
  const administrator = user !== null && isAdministrator(user);
  const { workId, operation, page, pageCount, snapshot, favorites, scope, id, favorite } = input;
  if (typeof workId !== "number" || !Number.isSafeInteger(workId) || workId < 1) return new Response(null, { status: 400 });
  const access = workReadCondition(user);
  // Read access, the active archive and its slot bindings in one round trip.
  const row = await runtime.db.prepare(`SELECT w.netplay_space_id,w.language,
    a.manifest_sha256,a.netplay_service,c.config_json,
    (SELECT json_group_array(json_object('slot_key',b.slot_key,'id',s.id,'external_endpoint',s.external_endpoint))
      FROM work_netplay_slot_bindings b JOIN netplay_spaces s ON s.id=b.space_id WHERE b.work_id=w.id) AS bindings
    FROM works w
    LEFT JOIN archive_versions a ON a.work_id=w.id AND a.is_current=1 AND a.purged_at IS NULL
    LEFT JOIN verified_web_configs c ON c.manifest_sha256=a.manifest_sha256
    WHERE w.id=? AND ${access.sql}`)
    .bind(workId, ...access.binds).first<{
      netplay_space_id: number | null; language: string; manifest_sha256: string | null;
      netplay_service: number | null; config_json: string | null; bindings: string;
    }>();
  if (!row) return new Response(null, { status: 404 });
  const unscoped = administrator && scope === undefined;
  const config = row.manifest_sha256 && row.netplay_service !== null
    ? await loadNetplayArchiveConfig(runtime, row.manifest_sha256, row.config_json) : undefined;
  const keys = config?.netplaySlots?.map(slot => slot.key) ?? [];
  const slots = JSON.parse(row.bindings) as { slot_key: string; id: number; external_endpoint: string | null }[];
  const bindings = slots.filter(binding => keys.includes(binding.slot_key));
  if (operation === "available" && input.includeOnline === true) {
    const relay = runtime.origin === productionNetplaySiteOrigin ? productionNetplayHongKongOrigin : stagingNetplayHongKongOrigin;
    const counts = await requestJsonValue<Record<string, number>>(new URL("/online", relay), {
      redirect: "manual", signal: AbortSignal.timeout(4000),
    });
    const online: Record<string, number> = {};
    for (const binding of bindings) {
      if (!binding.external_endpoint) continue;
      const endpoint = new URL(binding.external_endpoint);
      const count = counts[endpoint.pathname];
      if (endpoint.origin === relay && Number.isInteger(count) && count >= 0) online[binding.slot_key] = count;
    }
    return json({ available: true, online, accountId });
  }
  if (!keys.length && row.netplay_space_id === null) return new Response(null, { status: 404 });
  const sharedSlot = !keys.length && row.netplay_space_id !== null
    ? await runtime.db.prepare(`SELECT MIN(slot_key) AS slot_key FROM work_netplay_slot_bindings
        WHERE space_id=? HAVING COUNT(DISTINCT slot_key)=1`).bind(row.netplay_space_id).first<string>("slot_key")
    : null;
  const space = unscoped || keys.length ? null : row.netplay_space_id;
  const classicSpace = Number(runtime.env.GYOKURO_V11_SPACE_ID);
  const newSpace = Number(runtime.env.GYOKURO_V12_SPACE_ID);
  const legacyRelated = row.netplay_space_id === newSpace ? classicSpace
    : row.netplay_space_id === classicSpace ? newSpace : 0;
  const relatedSpaces = keys.length ? bindings.map(binding => binding.id) : sharedSlot ? [] : legacyRelated ? [legacyRelated] : null;
  const ruleset = keys.length ? typeof input.ruleset === "string" && keys.includes(input.ruleset) ? input.ruleset : undefined
    : sharedSlot ?? (legacyRelated && !(input.ruleset === "all" && row.netplay_space_id === newSpace)
      ? input.ruleset === "1.2.0" ? "1.2.0" : "1.1.0" : undefined);
  const scopedWork = !unscoped && keys.length ? workId : null;
  if (operation === "available") return json({ available: true, accountId });
  if (operation === "list") {
    if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > 100000) return new Response(null, { status: 400 });
    if (scope !== undefined && scope !== "mine" && scope !== "all") return new Response(null, { status: 400 });
    if (pageCount !== undefined && pageCount !== 1 && pageCount !== 3 && pageCount !== REPLAY_SUMMARY_PAGES)
      return new Response(null, { status: 400 });
    if (snapshot !== undefined && (typeof snapshot !== "number" || !Number.isSafeInteger(snapshot) || snapshot < 0)) {
      return new Response(null, { status: 400 });
    }
    if (accountId === null && (favorites === true || scope === "mine")) return new Response(null, { status: 401 });
    let fighters: number[] | undefined;
    let bySeat = false;
    let version = ruleset;
    if (input.filter !== undefined) {
      const filter = input.filter;
      if (!filter || typeof filter !== "object" || scope === undefined ||
          !("fighters" in filter) || !Array.isArray(filter.fighters) || filter.fighters.length > 2) {
        return new Response(null, { status: 400 });
      }
      if ("bySeat" in filter) {
        if (filter.bySeat !== true || scope !== "mine" || favorites === true || filter.fighters.length !== 2)
          return new Response(null, { status: 400 });
        bySeat = true;
      }
      if (!filter.fighters.every(id => Number.isInteger(id) && id >= (bySeat ? 0 : 1) && id <= 19 && id !== 16))
        return new Response(null, { status: 400 });
      fighters = bySeat ? filter.fighters : [...filter.fighters].sort((a, b) => a - b);
      if ("version" in filter) {
        if (typeof filter.version !== "string" || !keys.includes(filter.version) || (ruleset && ruleset !== filter.version)) {
          return new Response(null, { status: 400 });
        }
        version = filter.version;
      }
    }
    // Older games retain their administrator/member defaults; guests browse the shared space.
    const listScope = scope ?? (administrator || accountId === null ? "all" : "mine");
    return json({ ...await listNetplayReplays(runtime, accountId, space, page, favorites === true, listScope,
      row.language, pageCount ?? 1, snapshot ?? null, version, relatedSpaces, scopedWork, fighters, bySeat),
      accountId });
  }
  if (operation === "favorite" && accountId === null) return new Response(null, { status: 401 });
  if (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return new Response(null, { status: 400 });
  const replay = await getNetplayReplay(runtime, accountId, space, id, row.language, ruleset, relatedSpaces, scopedWork);
  if (!replay) return new Response(null, { status: 404 });
  if (operation === "favorite" && typeof favorite === "boolean" && accountId !== null) {
    await setNetplayReplayFavorite(runtime, accountId, id, favorite);
    return json({ favorite, accountId });
  }
  if (operation !== "detail" && operation !== "frames") return new Response(null, { status: 400 });
  const data = operation === "detail" && replay.start ? { version: 1, start: replay.start }
    : await readNetplayReplay(runtime, id, replay.terminal, operation === "frames", replay.revision);
  if (!data) return new Response(null, { status: 404 });
  return json({ ...replay, ...data, accountId });
}
