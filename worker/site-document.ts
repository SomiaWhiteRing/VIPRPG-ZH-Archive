import { getSiteAnalyticsConfig } from "../app/.server/analytics";
import { sanitizeRedirectPath } from "../app/.server/auth/redirect";
import { parseCookie, SESSION_COOKIE_NAME } from "../app/.server/auth/session-token";
import { applicationDocument } from "../app/.server/document-handler";
import type { AppRuntime } from "../app/.server/runtime";
import { parseUiLocale } from "../lib/i18n/locale";
import { catalogDocument, catalogRouteEnabled } from "./catalog-document";
import { publicDocumentRoute } from "./public-document-route";

export async function siteDocument(runtime: AppRuntime) {
  const request = runtime.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== runtime.origin) return applicationDocument(runtime);

  const anonymous = !parseCookie(request.headers.get("Cookie"), SESSION_COOKIE_NAME) &&
    !request.headers.has("Authorization") && request.headers.get("Sec-Fetch-Dest") !== "iframe";
  const shell = await catalogDocument(runtime, url, anonymous);
  if (shell) return shell;
  if (!anonymous) return applicationDocument(runtime);

  const account = ["/login", "/register", "/forgot-password"].includes(url.pathname);
  const staticPage = (account || ["/about", "/installed", "/material-search", "/search"].includes(url.pathname)) &&
    [...url.searchParams.keys()].every(key => key === "lang" || (account && key === "next"));
  if (staticPage) {
    const { default: documents } = await import("virtual:astro-static");
    const mode = parseUiLocale(url.searchParams.get("lang")) ? "lang" : "auto";
    let html = documents[`${runtime.uiLocale}/${mode}${url.pathname}`];
    if (account) {
      const next = sanitizeRedirectPath(url.searchParams.get("next"), url.pathname === "/forgot-password" ? "/login" : "/");
      // The form's value is an HTML attribute. Links and island props use
      // the encoded form. Replace in one pass so input never becomes a slot.
      const attribute = next.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const encoded = encodeURIComponent(next).replaceAll("'", "%27");
      html = html.replace(/(%2F|\/)__viprpg_return__/g, (_, prefix) => prefix === "/" ? attribute : encoded);
    }
    const response = new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Server-Timing": "astro;desc=static" },
    });
    return withAnalytics(runtime, response);
  }
  if (!publicDocumentRoute(url)) return applicationDocument(runtime);
  if (url.pathname !== "/games" || catalogRouteEnabled(runtime.env, "games")) {
    if (!runtime.env.PUBLIC_READ_MODELS && ["/catalogs", "/creators", "/resources"].includes(url.pathname)) {
      const { renderIndex } = await import("./astro-documents");
      return withAnalytics(runtime, await renderIndex(runtime, url.pathname));
    }
    runtime.publicDocumentVersion = import.meta.env.VITE_DOCUMENT_BUILD;
    const response = runtime.env.PUBLIC_READ_MODELS
      ? await runtime.env.PUBLIC_READ_MODELS.getByName(`html/${runtime.uiLocale}${url.pathname}${url.search}`)
        .fetch(new Request(url, { headers: { "Accept-Language": runtime.uiLocale } }))
      : await applicationDocument(runtime);
    return withAnalytics(runtime, response);
  }

  // The original anonymous /games fallback remains available when the catalog is disabled.
  const version = import.meta.env.VITE_DOCUMENT_BUILD;
  // HTML embeds build-specific asset URLs and network dimensions for analytics.
  const analytics = encodeURIComponent(JSON.stringify(getSiteAnalyticsConfig(runtime)));
  const cacheKey = `${url.origin}/__cache/anonymous-pages/${version}/${runtime.uiLocale}/${analytics}${url.pathname}`;
  const cache = await caches.open("viprpg-public-pages");
  const cached = await cache.match(cacheKey).catch(() => undefined);
  if (cached) {
    const response = new Response(cached.body, cached);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.append("Server-Timing", "public-page-cache;desc=HIT");
    return response;
  }

  const response = await applicationDocument(runtime);
  if (response.status === 200 && response.headers.get("Content-Type")?.startsWith("text/html")
    && !response.headers.has("Set-Cookie") && !response.headers.has("Vary")) {
    // The shared copy is short-lived. The client response remains private, no-store.
    const shared = new Response(response.clone().body, response);
    shared.headers.set("Cache-Control", "public, max-age=30");
    runtime.execution.waitUntil(cache.put(cacheKey, shared).catch(() => {
      console.error("Public page cache write failed");
    }));
  }
  return response;
}
function withAnalytics(runtime: AppRuntime, response: Response) {
  const analytics = getSiteAnalyticsConfig(runtime);
  if (!analytics || response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("text/html")) return response;
  return new HTMLRewriter()
    .on('meta[name="viprpg-edge-context"]', {
      element(element) { element.setAttribute("content", new URLSearchParams(analytics.context).toString()); },
    })
    .on('meta[name="viprpg-analytics"]', {
      element(element) { element.setAttribute("content", JSON.stringify(analytics)); },
    }).transform(response);
}
