import { creditCatalogResponse } from "./app/.server/db/credit-catalog";
import { positiveIdOrNull } from "./lib/params";
import { catalogDocument, catalogRouteEnabled } from "./worker/catalog-document";
import { catalogResponse, catalogRevision, memberCatalogResponse, publicCatalogCounts } from "./app/.server/db/public-game-filter-index";
import { publicDocumentRoute } from "./worker/public-document-route";
import { sanitizeRedirectPath } from "./app/.server/auth/redirect";
import { parseUiLocale } from "./lib/i18n/locale";
import { applicationDocument } from "./app/.server/document-handler";
export { PublicReadModels } from "./worker/public-read-models";
import { Hono } from "hono";
import { HttpError, json } from "./lib/http";
import { ingestWindyReport } from "./app/.server/windy-reports";
import { DurableObject } from "cloudflare:workers";
import { api } from "./app/.server/api";
import { getSiteAnalyticsConfig } from "./app/.server/analytics";
import { refreshSessionCookie } from "./app/.server/auth/session";
import { getCurrentUser } from "./app/.server/auth/current-user";
import { parseCookie, SESSION_COOKIE_NAME } from "./app/.server/auth/session-token";
import { createRuntime } from "./app/.server/runtime";
import type { AppRuntime } from "./app/.server/runtime";
import { maybeHandleArchiveDownload } from "./worker/archive-download.mjs";
import { maybeHandleEasyRpgAsset } from "./worker/easyrpg-assets";
import { maybeHandleNetplayRoom } from "./worker/netplay-room";
import { runScheduledArchiveGc } from "./worker/archive-gc.mjs";
import { cleanupCommentImages } from "./app/.server/comments/image-cleanup";
import { cleanupDirectMessageImages } from "./app/.server/messages/image-cleanup";
import { drainViewMerges } from "./app/.server/views/service";
import { runScheduledAuditReports } from "./app/.server/db/audit-reports";
import { DAILY_AUDIT_CRON } from "./lib/audit-report-config.mjs";
import { enqueueWebPush } from "./app/.server/push/outbox";
import { consumeWebPush } from "./app/.server/push/service";
import { crawlerResponse, publicRobots, isFilteredGameList, isFilteredCreditWorkList } from "./lib/crawl-policy";

export { ProfileScan } from "./worker/profile-scan";
export { ViewStats } from "./app/.server/views/durable-object";
export { EternalSeaRoom } from "./app/.server/sea/durable-object";
export { MessageRoom } from "./app/.server/messages/durable-object";
export { NetplayRoom } from "./worker/netplay-room";

// Preserve the provisioned staging namespace from the netplay experiment.
export class GyokuroLobby extends DurableObject<CloudflareEnv> {}

async function render(request: Request, runtime: AppRuntime) {
  const url = new URL(request.url);
  if (/^\/(?:(?:games|tags)|(?:characters|creators)\/[1-9]\d*\/works|users\/[1-9]\d*\/(?:timeline|comments))\/?$/.test(url.pathname)) {
    const document = await catalogDocument(runtime, url);
    if (document) return document;
  }
  if (request.method === "GET" && url.origin === runtime.origin &&
      !parseCookie(request.headers.get("Cookie"), SESSION_COOKIE_NAME) && !request.headers.has("Authorization") &&
      request.headers.get("Sec-Fetch-Dest") !== "iframe") {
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
    if (publicDocumentRoute(url) && (url.pathname !== "/games" || catalogRouteEnabled(runtime.env, "games"))) {
      if (!runtime.env.PUBLIC_READ_MODELS && ["/catalogs", "/creators", "/resources"].includes(url.pathname)) {
        const { renderIndex } = await import("./worker/astro-documents");
        return withAnalytics(runtime, await renderIndex(runtime, url.pathname));
      }
      runtime.publicDocumentVersion = import.meta.env.VITE_DOCUMENT_BUILD;
      const response = runtime.env.PUBLIC_READ_MODELS
        ? await runtime.env.PUBLIC_READ_MODELS.getByName(`html/${runtime.uiLocale}${url.pathname}${url.search}`)
          .fetch(new Request(url, { headers: { "Accept-Language": runtime.uiLocale } }))
        : await applicationDocument(runtime);
      return withAnalytics(runtime, response);
    }
  }
  const version = import.meta.env.VITE_DOCUMENT_BUILD;
  if (request.method !== "GET" || url.origin !== runtime.origin || url.search
    || !["/", "/explore", "/games"].includes(url.pathname) || (url.pathname === "/games" && catalogRouteEnabled(runtime.env, "games"))
    || request.headers.has("Authorization")
    || parseCookie(request.headers.get("Cookie"), SESSION_COOKIE_NAME)
    || request.headers.get("Sec-Fetch-Dest") === "iframe") {
    return applicationDocument(runtime);
  }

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
// Repeated requests from blocked scans can finish before the next actor RPC.
const recentProfileBlocks = new Map<string, number>();
const MAX_RECENT_PROFILE_BLOCKS = 256;

function needsEagerSessionLocale(method: string, path: string): boolean {
  if (method === "OPTIONS") return false;
  if (/^\/(?:assets\/|icon\/|notification-sw\.js$|play\/runtime\/|play\/sw\.js$|play\/player(?:\.html)?$|robots\.txt$|__manifest$|sitemap\.xml$|sitemaps\/|discussions\/sitemap(?:s\/|\.xml$))/.test(path))
    return false;
  if (method === "GET" || method === "HEAD") {
    if (/^\/api\/catalog(?:\/counts)?$/.test(path)) return false;
    if (/^\/api\/(?:health(?:\/|$)|media\/blobs\/|comments\/images\/|discussions\/images\/|toy\/gyokuro-netplay\/avatar\/|archive-versions\/[^/]+\/(?:download|file-index|kai-import)$|tool-artifacts\/[^/]+\/download$|tools\/[^/]+\/updates\/)/.test(path))
      return false;
  }
  return true;
}

const app = new Hono<{
  Bindings: CloudflareEnv;
  Variables: { runtime: AppRuntime };
}>();

app.post("/api/tools/windy-translator/error-reports", async c => {
  const rt = createRuntime(c.req.raw, c.env, c.executionCtx, import.meta.env.DEV);
  try {
    return await ingestWindyReport(rt);
  } catch (error) {
    if (error instanceof HttpError) return new Response(null, { status: error.status });
    console.error("Windy error report storage failed");
    return new Response(null, { status: 503, headers: {"Retry-After":"60"} });
  }
});
app.use("*", async (c, next) => {
  const crawlResponse = crawlerResponse(c.req.raw);
  if (crawlResponse) {
    if (c.env.SITE_NOINDEX === "true") crawlResponse.headers.set("X-Robots-Tag", "noindex, nofollow");
    return crawlResponse;
  }
  const runtime = createRuntime(c.req.raw, c.env, c.executionCtx, import.meta.env.DEV);
  c.set("runtime", runtime);
  const profile = c.req.method === "GET" && /^\/users\/(\d+)\/?$/.exec(c.req.path);
  const ip = profile && c.req.raw.headers.get("cf-connecting-ip");
  if (profile && ip && c.env.PROFILE_SCAN) {
    const user = await getCurrentUser(runtime);
    const source = user ? `user:${user.id}` : `ip:${ip}`;
    const key = `${runtime.origin}/${c.req.raw.cf?.colo ?? "local"}/${source}`;
    const now = Date.now();
    const blockedUntil = recentProfileBlocks.get(key) ?? 0;
    let retry = blockedUntil > now ? Math.ceil((blockedUntil - now) / 1000) : 0;
    if (retry <= 0) {
      if (blockedUntil) recentProfileBlocks.delete(key);
      retry = await c.env.PROFILE_SCAN.getByName(key).visit(profile[1].replace(/^0+(?=\d)/, ""));
      if (retry) {
        if (recentProfileBlocks.size >= MAX_RECENT_PROFILE_BLOCKS) {
          for (const [entryKey, until] of recentProfileBlocks) {
            if (until <= now || recentProfileBlocks.size >= MAX_RECENT_PROFILE_BLOCKS) {
              recentProfileBlocks.delete(entryKey);
              if (recentProfileBlocks.size < MAX_RECENT_PROFILE_BLOCKS) break;
            }
          }
        }
        recentProfileBlocks.set(key, now + retry * 1000);
      }
    }
    if (retry) return new Response(null, { status: 429, headers: { "Retry-After": String(retry), "Cache-Control": "no-store" } });
  } else if (needsEagerSessionLocale(c.req.method, c.req.path)) {
    await getCurrentUser(runtime);
  }
  await next();
  if (c.req.method === "POST" && c.res.status >= 200 && c.res.status < 400 &&
      /^\/api\/(?:works\/(?:external|[1-9]\d*\/(?:owned|delete))|admin\/(?:works\/[1-9]\d*\/(?:update|merge|lifecycle|maintainers)|archive-versions\/[1-9]\d*\/update)|imports\/[1-9]\d*\/commit)\/?$/.test(c.req.path)) {
    // Preserve the outcome of the committed edit if the subsequent D1 read fails.
    const revision = await catalogRevision(runtime, true).catch(error => console.error("Catalog revision read failed", error));
    if (revision) c.header("X-Catalog-Revision", revision);
  }
  if (runtime.sessionCookieRefresh && c.res.status >= 200 && c.res.status < 400
    && c.req.path !== "/api/inbox/device-notifications"
    && !c.res.headers.getSetCookie().some((cookie) => cookie.startsWith(`${SESSION_COOKIE_NAME}=`))) {
    const cookie = await refreshSessionCookie(runtime, runtime.sessionCookieRefresh).catch(() => {
      console.error("Session renewal failed");
    });
    if (cookie) {
      c.header("Cache-Control", "private, no-store");
      c.header("Set-Cookie", cookie, { append: true });
    }
  }
  if (c.env.SITE_NOINDEX === "true") {
    c.header("X-Robots-Tag", "noindex, nofollow");
  } else if (
    (/^\/games(?:\.data)?\/?$/.test(c.req.path) &&
      isFilteredGameList(new URL(c.req.url).searchParams)) ||
    (/^\/(?:creators|characters)\/[1-9]\d*\/works(?:\.data)?\/?$/.test(c.req.path) &&
      isFilteredCreditWorkList(new URL(c.req.url).searchParams))
  ) {
    c.header("X-Robots-Tag", "noindex, follow");
  }
});
app.get("/robots.txt", (c) => c.text(c.env.SITE_NOINDEX === "true"
  ? "User-agent: *\nDisallow: /\n"
  : publicRobots(c.get("runtime").origin)));
app.all(
  "/api/archive-versions/:id/file-index",
  async (c) =>
    (await maybeHandleArchiveDownload(c.req.raw, c.env, c.executionCtx)) ??
    c.notFound(),
);
app.all(
  "/api/archive-versions/:id/kai-import",
  async (c) =>
    (await maybeHandleArchiveDownload(c.req.raw, c.env, c.executionCtx)) ??
    c.notFound(),
);
app.all(
  "/api/archive-versions/:id/download",
  async (c) =>
    (await maybeHandleArchiveDownload(c.req.raw, c.env, c.executionCtx)) ??
    c.notFound(),
);
app.get("/api/catalog", async c => {
  const runtime = c.get("runtime");
  const route = c.req.header("X-Library-Route");
  if (route && !catalogRouteEnabled(c.env, route))
    return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
  const response = await catalogResponse(runtime);
  response.headers.set("Vary", "Cookie, Authorization, X-Library-Route");
  if (route && await getCurrentUser(runtime)) response.headers.set("X-Catalog-Member", "1");
  return response;
});
app.get("/api/catalog/credits/:subject/:id", c => {
  const subject = c.req.param("subject"), id = positiveIdOrNull(c.req.param("id"));
  if (!id || (subject !== "character" && subject !== "creator")) return c.notFound();
  return creditCatalogResponse(c.get("runtime"), subject, id);
});
app.get("/api/catalog/member", c => memberCatalogResponse(c.get("runtime")));
app.get("/api/catalog/counts", async c => {
  const ids = c.req.query("ids");
  if (ids !== undefined && !/^[1-9]\d{0,15}(?:,[1-9]\d{0,15}){0,19}$/.test(ids)) return c.body(null, 400);
  return json(await publicCatalogCounts(c.get("runtime"), ids?.split(",").map(Number)));
});
app.route("/", api);
app.all("*", async (c) => {
  if (
    /^\/(?:_astro\/|assets\/|icon\/|notification-sw\.js$|play\/runtime\/|play\/sw\.js$|play\/player(?:\.html)?$)/.test(
      c.req.path,
    )
  )
    return c.env.ASSETS.fetch(c.req.raw);
  const runtime = c.get("runtime");
  const response = await render(c.req.raw, runtime);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});

// Record the isolate's first HTTP invocation before any await; a new connection
// or a repeated Cloudflare colo alone cannot identify a cold request.
let firstFetch = true;
export default {
  async fetch(request, env, ctx) {
    const first = firstFetch;
    firstFetch = false;
    const response = (await maybeHandleNetplayRoom(request, env, ctx))
      ?? (await maybeHandleEasyRpgAsset(request, env.ASSETS))
      ?? await app.fetch(request, env, ctx);
    if (first && /^(?:games|tags|characters|creators|user-timeline|user-comments)-shell;desc=built$/.test(response.headers.get("Server-Timing") ?? ""))
      response.headers.append("Server-Timing", "worker-first-fetch");
    return response;
  },
  async queue(batch, env, ctx) {
    await consumeWebPush(batch, createRuntime(new Request(env.APP_ORIGIN), env, ctx));
  },
  scheduled(controller, env, ctx) {
    if (controller.cron === DAILY_AUDIT_CRON) {
      ctx.waitUntil(runScheduledAuditReports(env.DB, controller.scheduledTime));
      return;
    }
    ctx.waitUntil(drainViewMerges(env).catch(() => {
      console.error("Scheduled view merge retry failed");
    }));
    ctx.waitUntil(enqueueWebPush(env).catch(() => console.error("Web Push outbox retry failed")));
    ctx.waitUntil(
      runScheduledArchiveGc(env, {
        trigger: "scheduled",
        cron: controller.cron,
      })
        .then(async (report) => {
          console.log("Scheduled archive GC completed", JSON.stringify(report));
          console.log("Comment image cleanup completed", JSON.stringify(await cleanupCommentImages(env.DB, env.ARCHIVE_BUCKET)));
          await cleanupDirectMessageImages(env.DB, env.ARCHIVE_BUCKET);
        })
        .catch((error) => {
          console.error("Scheduled archive GC failed", error);
        }),
    );
  },
} satisfies ExportedHandler<CloudflareEnv>;
