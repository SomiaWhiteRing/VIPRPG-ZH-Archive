import { RouterContextProvider } from "react-router";
import { getSiteAnalyticsConfig } from "../app/.server/analytics";
import { productionDocumentHandler } from "../app/.server/document-handler";
import { runtimeContext } from "../app/.server/router-context";
import { createRuntime, type AppRuntime } from "../app/.server/runtime";
import { parseCookie, SESSION_COOKIE_NAME } from "../app/.server/auth/session-token";
import { isFilteredGameList } from "../lib/crawl-policy";
import { normalizeEntityName } from "../lib/entity-name";
import { parseUiLocale } from "../lib/i18n/locale";
import { translate } from "../lib/i18n/core";
import { pageMetaDescriptors } from "../lib/ui/page-metadata";

const documents = new Map<string, { bytes: ArrayBuffer; headers: Headers }>();

export function catalogRouteEnabled(env: CloudflareEnv, route: string) {
  return route === "games" ? env.CATALOG_GAMES_CLIENT !== "false" : route === "tags" && env.CATALOG_TAGS_CLIENT !== "false";
}

export async function catalogDocument(runtime: AppRuntime, url: URL) {
  const route = url.pathname.replace(/^\/|\/$/g, "");
  if (!catalogRouteEnabled(runtime.env, route) || url.origin !== runtime.origin || runtime.request.method !== "GET") return;
  const params = url.searchParams;
  const tag = normalizeEntityName(params.get("tag") ?? "");
  if (route === "games") {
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
  const { handler, version } = await productionDocumentHandler();
  const key = [url.origin, version, route, locale, lang].join("/");
  let saved = documents.get(key);
  if (!saved) {
    // Only the build's anonymous chrome and empty outlet enter this cache.
    const template = new URL("/" + route, url.origin);
    template.searchParams.set("sort", "title");
    if (lang) template.searchParams.set("lang", lang);
    const request = new Request(template, { headers: { "Accept-Language": locale } });
    const clean = createRuntime(request, runtime.env, runtime.execution);
    clean.catalogShell = true;
    clean.publicDocumentVersion = version;
    const context = new RouterContextProvider();
    context.set(runtimeContext, clean);
    const response = await handler(request, context);
    if (response.status !== 200 || response.headers.has("Set-Cookie")) return;
    saved = { bytes: await response.arrayBuffer(), headers: new Headers(response.headers) };
    documents.set(key, saved);
  }
  const title = route === "games" ? translate(locale, "core.nav.games") : translate(locale, "tags.ui.selected", { name: tag });
  const [meta] = pageMetaDescriptors({ title, page: Number.parseInt(params.get("page") ?? "", 10) }, undefined, locale);
  const rewriter = new HTMLRewriter().on("title", { element(el) { if ("title" in meta) el.setInnerContent(String(meta.title)); } });
  const analytics = getSiteAnalyticsConfig(runtime);
  if (analytics) rewriter.on('meta[name="viprpg-edge-context"]', {
    element(el) { el.setAttribute("content", new URLSearchParams(analytics.context).toString()); },
  });
  return rewriter.transform(new Response(saved.bytes, { headers: saved.headers }));
}
