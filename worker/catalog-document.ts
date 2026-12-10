import { encodeDocumentShellName } from "./document-shell-name";
import { readTimelineCursor } from "../app/.server/db/timeline";
import { TIMELINE_FILTER_KINDS } from "../lib/dto/db/timeline";
import { parseAccountPage } from "../lib/params";
import { parseCommentTargetKind } from "../lib/comment-target";
import { RouterContextProvider } from "react-router";
import { getSiteAnalyticsConfig } from "../app/.server/analytics";
import { productionDocumentHandler } from "../app/.server/document-handler";
import { runtimeContext } from "../app/.server/router-context";
import { createRuntime, type AppRuntime } from "../app/.server/runtime";
import { parseCookie, SESSION_COOKIE_NAME } from "../app/.server/auth/session-token";
import { isFilteredCreditWorkList, isFilteredGameList } from "../lib/crawl-policy";
import { normalizeEntityName } from "../lib/entity-name";
import { parseUiLocale } from "../lib/i18n/locale";
import { translate } from "../lib/i18n/core";
import { pageMetaDescriptors } from "../lib/ui/page-metadata";

const documents = new Map<string, { bytes: ArrayBuffer; headers: Headers }>();

export function catalogRouteEnabled(env: CloudflareEnv, route: string) {
  if (route === "user-timeline") return env.PROFILE_TIMELINE_CLIENT !== "false";
  if (route === "user-comments") return env.PROFILE_COMMENTS_CLIENT !== "false";
  if (route === "characters") return env.CATALOG_CHARACTERS_CLIENT !== "false";
  if (route === "creators") return env.CATALOG_CREATORS_CLIENT !== "false";
  return route === "games" ? env.CATALOG_GAMES_CLIENT !== "false" : route === "tags" && env.CATALOG_TAGS_CLIENT !== "false";
}

export async function catalogDocument(runtime: AppRuntime, url: URL) {
  const credit = /^\/(characters|creators)\/([1-9]\d*)\/works\/?$/.exec(url.pathname);
  const profile = /^\/users\/([1-9]\d*)\/(timeline|comments)\/?$/.exec(url.pathname);
  const route = profile ? "user-" + profile[2] : credit?.[1] ?? url.pathname.replace(/^\/|\/$/g, "");
  if (!catalogRouteEnabled(runtime.env, route) || url.origin !== runtime.origin || runtime.request.method !== "GET") return;
  const params = url.searchParams;
  const tag = normalizeEntityName(params.get("tag") ?? "");
  if (profile) {
    const id = Number(profile[1]);
    if (!Number.isSafeInteger(id)) return;
    if (profile[2] === "comments") {
      if (!parseCommentTargetKind(params.get("kind")) && parseAccountPage(params.get("page") ?? undefined) === 1) return;
    } else {
      const kind = TIMELINE_FILTER_KINDS.find(value => value === params.get("kind"));
      const cursor = params.has("kind") && !kind ? null : params.get("cursor");
      if (!kind && !cursor) return;
      if (cursor) {
        try { readTimelineCursor(cursor, id, kind ?? null, null, runtime.uiLocale); }
        catch { return; } // The route owns the original cursor error response.
      }
    }
    const name = await runtime.db.withSession("first-primary").prepare(
      `SELECT display_name FROM users WHERE id=? AND status IN ('active','deleted')${route === "user-comments" ? " AND profile_show_comments=1" : ""}`,
    ).bind(id).first<string>("display_name");
    if (name === null) return;
    runtime.catalogSubjectName = name;
  } else if (credit) {
    if (!Number.isSafeInteger(Number(credit[2])) || (!isFilteredCreditWorkList(params) && !(Number(params.get("page")) > 1))) return;
    const character = route === "characters";
    const name = await runtime.db.withSession("first-primary").prepare(character
      ? "SELECT primary_name FROM characters WHERE id=?" : "SELECT name FROM creators WHERE id=? AND public_at IS NOT NULL")
      .bind(Number(credit[2])).first<string>(character ? "primary_name" : "name");
    if (name === null) return;
    runtime.catalogSubjectName = name;
  } else if (route === "games") {
    if (!isFilteredGameList(params) || tag || params.has("tag_source")) return;
  } else {
    if (!tag || ([...params.keys()].every(key => ["tag", "lang", "page"].includes(key)) &&
      params.getAll("tag").length === 1 && (!params.has("page") || params.get("page") === "1"))) return;
  }

  // Personalized chrome and iframe layout still come from this request.
  if (import.meta.env.DEV || runtime.request.headers.has("Authorization") ||
      parseCookie(runtime.request.headers.get("Cookie"), SESSION_COOKIE_NAME) ||
      runtime.request.headers.get("Sec-Fetch-Dest") === "iframe") {
    runtime.catalogShell = true;
    return;
  }
  const lang = parseUiLocale(params.get("lang"));
  const locale = runtime.uiLocale;
  const analytics = getSiteAnalyticsConfig(runtime);
  const shellKey = JSON.stringify([locale, lang, analytics?.measurementId, analytics?.gatewayPath]);
  let html: string | undefined;
  if (route === "games" || route === "tags") {
    const { shells } = route === "games" ? await import("virtual:games-shells") : await import("virtual:tags-shells");
    html = shells[shellKey];
  } else {
    const { shells } = route === "characters" ? await import("virtual:characters-shells")
      : route === "creators" ? await import("virtual:creators-shells")
      : route === "user-timeline" ? await import("virtual:user-timeline-shells")
      : await import("virtual:user-comments-shells");
    const parts = shells[shellKey];
    if (parts) html = parts[0] + encodeDocumentShellName(runtime.catalogSubjectName!) + parts[1];
  }
  const response = html ? new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Server-Timing": `${route}-shell;desc=built`,
  } }) : await renderCatalogShell(runtime, url, lang);
  if (!response) return;
  const title = profile ? [runtime.catalogSubjectName!, translate(locale, profile[2] === "comments" ? "timeline.feed.kind.comment" : "timeline.settings.title")]
    : credit ? [runtime.catalogSubjectName!, translate(locale, route === "characters" ? "character.works" : "creator.credits")] : route === "games" ? translate(locale, "core.nav.games") : translate(locale, "tags.ui.selected", { name: tag });
  const page = profile ? (profile[2] === "comments" ? parseAccountPage(params.get("page") ?? undefined) : undefined)
    : credit ? Number(params.get("page")) : Number.parseInt(params.get("page") ?? "", 10);
  const [meta] = pageMetaDescriptors({ title, page }, undefined, locale);
  const rewriter = new HTMLRewriter().on("title", { element(el) { if ("title" in meta) el.setInnerContent(String(meta.title)); } });
  if (analytics) rewriter.on('meta[name="viprpg-edge-context"]', {
    element(el) { el.setAttribute("content", new URLSearchParams(analytics.context).toString()); },
  });
  return rewriter.transform(response);
}

async function renderCatalogShell(runtime: AppRuntime, url: URL, lang: ReturnType<typeof parseUiLocale>) {
  const { handler, version } = await productionDocumentHandler();
  const key = JSON.stringify([url.origin, version, url.pathname, runtime.catalogSubjectName, runtime.uiLocale, lang]);
  let saved = documents.get(key);
  if (!saved) {
    // Only the build's anonymous chrome and empty outlet enter this cache.
    const template = new URL(url.pathname, url.origin);
    template.searchParams.set("sort", "title");
    if (lang) template.searchParams.set("lang", lang);
    const request = new Request(template, { headers: { "Accept-Language": runtime.uiLocale } });
    const clean = createRuntime(request, runtime.env, runtime.execution);
    clean.catalogShell = true;
    clean.catalogSubjectName = runtime.catalogSubjectName;
    clean.publicDocumentVersion = version;
    const context = new RouterContextProvider();
    context.set(runtimeContext, clean);
    const response = await handler(request, context);
    if (response.status !== 200 || response.headers.has("Set-Cookie")) return;
    saved = { bytes: await response.arrayBuffer(), headers: new Headers(response.headers) };
    documents.set(key, saved);
    if (documents.size > 128) documents.delete(documents.keys().next().value!);
  }
  return new Response(saved.bytes, { headers: saved.headers });
}
