import { getCurrentUser } from "@/app/.server/auth/current-user";
import { assertSameOrigin, SameOriginError } from "@/app/.server/auth/origin";
import { getNetplayReplay, listNetplayReplays, readNetplayReplay, setNetplayReplayFavorite } from "@/app/.server/db/netplay-replays";
import { workReadCondition } from "@/app/.server/db/work-visibility";
import { readJsonObject } from "@/app/.server/http/request";
import type { AppRuntime } from "@/app/.server/runtime";
import { isAdministrator } from "@/lib/authz/roles";
import { json } from "@/lib/http";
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
  const row = await runtime.db.prepare(`SELECT w.netplay_space_id,w.language FROM works w
    WHERE w.id=? AND w.netplay_space_id IS NOT NULL AND ${access.sql}`)
    .bind(workId, ...access.binds).first<{ netplay_space_id: number; language: string }>();
  if (!row) return new Response(null, { status: 404 });
  const space = administrator && scope === undefined ? null : row.netplay_space_id;
  const classicSpace = Number(runtime.env.GYOKURO_V11_SPACE_ID);
  const newSpace = Number(runtime.env.GYOKURO_V12_SPACE_ID);
  const relatedSpace = row.netplay_space_id === newSpace ? classicSpace || null
    : row.netplay_space_id === classicSpace ? newSpace || null : null;
  const mixed = input.ruleset === "all" && row.netplay_space_id === newSpace;
  const ruleset = relatedSpace && !mixed ? input.ruleset === "1.2.0" ? "1.2.0" : "1.1.0" : undefined;
  if (operation === "available") return json({ available: true, accountId });
  if (operation === "list") {
    if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > 100000) return new Response(null, { status: 400 });
    if (scope !== undefined && scope !== "mine" && scope !== "all") return new Response(null, { status: 400 });
    if (pageCount !== undefined && pageCount !== 1 && pageCount !== 3) return new Response(null, { status: 400 });
    if (snapshot !== undefined && (typeof snapshot !== "number" || !Number.isSafeInteger(snapshot) || snapshot < 0)) {
      return new Response(null, { status: 400 });
    }
    if (accountId === null && (favorites === true || scope === "mine")) return new Response(null, { status: 401 });
    // Older games retain their administrator/member defaults; guests browse the shared space.
    const listScope = scope ?? (administrator || accountId === null ? "all" : "mine");
    return json({ ...await listNetplayReplays(runtime, accountId, space, page, favorites === true, listScope,
      row.language, pageCount ?? 1, snapshot ?? null, ruleset, relatedSpace),
      accountId });
  }
  if (operation === "favorite" && accountId === null) return new Response(null, { status: 401 });
  if (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return new Response(null, { status: 400 });
  const replay = await getNetplayReplay(runtime, accountId, space, id, row.language, ruleset, relatedSpace);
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
