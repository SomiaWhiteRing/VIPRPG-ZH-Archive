import type { AppRuntime } from "@/app/.server/runtime";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { workReadCondition } from "@/app/.server/db/work-visibility";
import { parsePositiveId } from "@/app/.server/http/request";
import { HttpError } from "@/lib/http";
import { translate } from "@/lib/i18n/core";
import { parseEasyRpgConfig, type NetplaySlot } from "@/lib/archive/easyrpg-config";
import { getArchiveBucket } from "@/app/.server/storage/archive-bucket";
import { loadManifest } from "@/app/.server/storage/web-play-revision";

export async function getCurrentWorkNetplaySlots(runtime: AppRuntime, workId: number): Promise<NetplaySlot[] | null> {
  const row = await runtime.db.prepare(`SELECT a.manifest_sha256, c.config_json, a.netplay_service FROM archive_versions a
    JOIN works w ON w.id=a.work_id LEFT JOIN verified_web_configs c ON c.manifest_sha256=a.manifest_sha256
    WHERE a.work_id=? AND a.is_current=1 AND a.purged_at IS NULL AND w.status<>'deleted'`)
    .bind(workId).first<{ manifest_sha256: string; config_json: string | null; netplay_service: number | null }>();
  if (!row || row.netplay_service === null) return null;
  return (await loadNetplayArchiveConfig(runtime, row.manifest_sha256, row.config_json))?.netplaySlots ?? [];
}

export async function loadNetplayArchiveConfig(runtime: AppRuntime, hash: string, cached: string | null) {
  if (cached !== null) {
    const value: unknown = JSON.parse(cached);
    return value ? parseEasyRpgConfig(value) : undefined;
  }
  return (await loadManifest(getArchiveBucket(runtime), hash)).archiveVersion.easyRpg;
}

export type NetplayBinding = { slot_key: string; id: number; external_endpoint: string | null };

export const netplayBindingsSql = `(SELECT json_group_array(json_object('slot_key',b.slot_key,'id',ns.id,'external_endpoint',ns.external_endpoint))
  FROM work_netplay_slot_bindings b JOIN netplay_spaces ns ON ns.id=b.space_id WHERE b.work_id=w.id)`;

export async function getWorkNetplayBindings(runtime: AppRuntime, workId: number) {
  const { results } = await runtime.db.prepare(`SELECT b.slot_key, s.id, s.external_endpoint
    FROM work_netplay_slot_bindings b JOIN netplay_spaces s ON s.id=b.space_id WHERE b.work_id=?`)
    .bind(workId).all<NetplayBinding>();
  return results;
}

export async function listNetplaySpaces(runtime: AppRuntime) {
  const { results } = await runtime.db.prepare(
    "SELECT id, name, server_id, external_endpoint FROM netplay_spaces ORDER BY name, id",
  ).all<{ id: number; name: string; server_id: number | null; external_endpoint: string | null }>();
  return results;
}

export async function getWorkNetplaySpaceId(runtime: AppRuntime, workId: number) {
  return (await runtime.db.prepare("SELECT netplay_space_id FROM works WHERE id=?")
    .bind(workId).first<number>("netplay_space_id")) ?? null;
}

export async function isCloudflareSpaceReadable(runtime: AppRuntime, spaceId: number) {
  const access = workReadCondition(await getCurrentUser(runtime));
  return !!await runtime.db.prepare(
    `SELECT 1 FROM netplay_spaces s JOIN works w ON (w.netplay_space_id=s.id OR EXISTS (
       SELECT 1 FROM work_netplay_slot_bindings b WHERE b.work_id=w.id AND b.space_id=s.id))
     WHERE s.id=? AND s.external_endpoint IS NULL AND ${access.sql} LIMIT 1`,
  ).bind(spaceId, ...access.binds).first();
}

export async function listNetplayServers(runtime: AppRuntime) {
  const { results } = await runtime.db.prepare("SELECT id, name, origin FROM netplay_servers ORDER BY name, id")
    .all<{ id: number; name: string; origin: string }>();
  return results;
}

function readName(runtime: AppRuntime, form: FormData) {
  const name = String(form.get("name") ?? "").trim();
  if (!name || name.length > 80) throw new HttpError(400, translate(runtime.uiLocale, "admin.netplay.invalidName"), undefined, "admin.netplay.invalidName");
  return name;
}

function invalidServer(runtime: AppRuntime) {
  return new HttpError(400, translate(runtime.uiLocale, "admin.netplay.invalidProvider"), undefined, "admin.netplay.invalidProvider");
}

export async function saveNetplayServer(runtime: AppRuntime, form: FormData) {
  const name = readName(runtime, form);
  const raw = String(form.get("origin") ?? "").trim();
  const url = raw.length <= 2048 && URL.canParse(raw) ? new URL(raw) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + url.pathname ||
      !["/", "/api/netplay/v1", "/api/netplay/v1/"].includes(url.pathname)) {
    throw new HttpError(400, translate(runtime.uiLocale, "admin.netplay.invalidEndpoint"), undefined, "admin.netplay.invalidEndpoint");
  }
  const rawId = form.get("server_id");
  const id = rawId === null ? null : parsePositiveId(String(rawId), undefined, undefined, undefined, "admin.netplay.invalidProvider");
  const result = id === null
    ? await runtime.db.prepare("INSERT OR IGNORE INTO netplay_servers(name,origin) VALUES (?,?)").bind(name, url.origin).run()
    : await runtime.db.prepare("UPDATE OR IGNORE netplay_servers SET name=?,origin=? WHERE id=?").bind(name, url.origin, id).run();
  if (!result.meta.changes) throw invalidServer(runtime);
}

export async function saveNetplaySpace(runtime: AppRuntime, form: FormData) {
  const name = readName(runtime, form);
  const rawId = form.get("space_id");
  const id = rawId === null ? null : parsePositiveId(String(rawId), undefined, undefined, undefined, "admin.netplay.invalidSpaceId");
  const selected = form.get("server_id");
  if (selected === "legacy" && id !== null) {
    // An existing custom endpoint can still be renamed without changing its route.
    const result = await runtime.db.prepare("UPDATE netplay_spaces SET name=? WHERE id=? AND server_id IS NULL AND external_endpoint IS NOT NULL")
      .bind(name, id).run();
    if (!result.meta.changes) throw invalidServer(runtime);
    return;
  }
  const server = selected === "cloudflare" ? null : parsePositiveId(String(selected ?? ""), undefined, undefined, undefined, "admin.netplay.invalidProvider");
  if (server !== null && !await runtime.db.prepare("SELECT 1 FROM netplay_servers WHERE id=?").bind(server).first()) {
    throw invalidServer(runtime);
  }
  if (id === null) {
    await runtime.db.prepare("INSERT INTO netplay_spaces(name,server_id) VALUES (?,?)").bind(name, server).run();
  } else {
    const result = await runtime.db.prepare("UPDATE netplay_spaces SET name=?,server_id=? WHERE id=?")
      .bind(name, server, id).run();
    if (!result.meta.changes) throw new HttpError(404, translate(runtime.uiLocale, "admin.netplay.notFound"), undefined, "admin.netplay.notFound");
  }
}

export async function setWorkNetplaySpace(runtime: AppRuntime, workId: number, spaceId: number | null) {
  if (spaceId !== null && !await runtime.db.prepare("SELECT 1 FROM netplay_spaces WHERE id=?").bind(spaceId).first()) {
    throw new HttpError(404, translate(runtime.uiLocale, "admin.netplay.notFound"), undefined, "admin.netplay.notFound");
  }
  const result = await runtime.db.prepare("UPDATE works SET netplay_space_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status<>'deleted'")
    .bind(spaceId, workId).run();
  if (!result.meta.changes) throw new HttpError(404, translate(runtime.uiLocale, "admin.netplay.workNotFound"), undefined, "admin.netplay.workNotFound");
}

export async function setWorkNetplayBindings(runtime: AppRuntime, workId: number, bindings: Map<string, number | null>) {
  const selected = [...bindings.values()].filter(id => id !== null);
  if (new Set(selected).size !== selected.length) {
    throw new HttpError(400, translate(runtime.uiLocale, "admin.netplay.invalidSpaceId"), undefined, "admin.netplay.invalidSpaceId");
  }
  const available = new Set((await listNetplaySpaces(runtime)).map(space => space.id));
  if (selected.some(id => !available.has(id))) {
    throw new HttpError(404, translate(runtime.uiLocale, "admin.netplay.notFound"), undefined, "admin.netplay.notFound");
  }
  await runtime.db.batch([...bindings].map(([key, space]) => space === null
    ? runtime.db.prepare("DELETE FROM work_netplay_slot_bindings WHERE work_id=? AND slot_key=?").bind(workId, key)
    : runtime.db.prepare(`INSERT INTO work_netplay_slot_bindings(work_id,slot_key,space_id) VALUES (?,?,?)
        ON CONFLICT(work_id,slot_key) DO UPDATE SET space_id=excluded.space_id`).bind(workId, key, space)));
}
