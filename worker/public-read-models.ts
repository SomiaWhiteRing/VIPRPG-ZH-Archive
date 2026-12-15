import { publicDocumentRoute } from "./public-document-route";
import { DurableObject } from "cloudflare:workers";
import { applicationDocument } from "../app/.server/document-handler";
import { createRuntime, type AppRuntime } from "../app/.server/runtime";
import { loadCharacterIndex } from "../app/.server/db/character-index";
import { buildCatalog, liveCatalogCounts } from "../app/.server/db/public-game-filter-index";
import type { PublicCatalog } from "../lib/public-catalog";
import { viewCounts } from "../app/.server/views/service";
import type { StatKind } from "../lib/view-stats";

type DocumentState = { stamp: string; etag: string; headers: [string, string][]; counters: { kind: StatKind; id: number; fallback: number; count: number }[] };
type Rendered = { bytes: ArrayBuffer; status: number; headers: [string, string][] };

export class PublicReadModels extends DurableObject<CloudflareEnv> {
  private rendering?: { stamp: string; task: Promise<Rendered> };

  private characters?: { stamp: string; task: ReturnType<typeof loadCharacterIndex> };

  private catalog?: { revision: string; task: Promise<PublicCatalog> };

  async workCatalog(revision: string): Promise<PublicCatalog> {
    if (this.catalog?.revision === revision) return this.catalog.task;
    const runtime = createRuntime(new Request(this.env.APP_ORIGIN), this.env, this.ctx);
    const task = buildCatalog(runtime, "public_works").then(result => result.catalog);
    this.catalog = { revision, task };
    try {
      const catalog = await task;
      // An edit may have committed after the requesting Worker read its stamp.
      if (this.catalog?.task === task) this.catalog.revision = catalog.revision;
      return catalog;
    } catch (error) {
      if (this.catalog?.task === task) this.catalog = undefined;
      throw error;
    }
  }

  async characterIndex(stamp: string) {
    if (this.characters?.stamp === stamp) return this.characters.task;
    const task = this.readCharacters(stamp);
    this.characters = { stamp, task };
    try { return await task; }
    catch (error) {
      if (this.characters?.task === task) this.characters = undefined;
      throw error;
    }
  }

  private async readCharacters(stamp: string) {
    const key = "public-index/v1/characters.json";
    const stored = await this.env.ARCHIVE_BUCKET.get(key).catch(() => null);
    if (stored?.customMetadata?.stamp === stamp) return stored.json<Awaited<ReturnType<typeof loadCharacterIndex>>>();
    await stored?.body.cancel();
    const data = await loadCharacterIndex(createRuntime(new Request(this.env.APP_ORIGIN), this.env, this.ctx));
    await this.env.ARCHIVE_BUCKET.put(key, JSON.stringify(data), { customMetadata: { stamp } })
      .catch(error => console.error("Character index store failed", error));
    return data;
  }

  async fetch(request: Request) {
    const url = new URL(request.url);
    const route = publicDocumentRoute(url);
    if (!route || url.origin !== this.env.APP_ORIGIN || request.method !== "GET" ||
        request.headers.has("Cookie") || request.headers.has("Authorization"))
      return new Response(null, { status: 404 });
    const runtime = createRuntime(request, this.env, this.ctx);
    runtime.publicDocumentVersion = import.meta.env.VITE_DOCUMENT_BUILD;
    const { section, id } = route;
    const table = section === "games" || section === "play" ? "public_works" : section === "discussions" ? "forum_public_topics"
      : section === "users" ? "users" : section === "creators" ? "creators" : "characters";
    const visible = id ? ` AND EXISTS(SELECT 1 FROM ${table} WHERE id=?1${section === "creators" ? " AND public_at IS NOT NULL" :
      section === "users" ? " AND status IN ('active','deleted')" : ""})` : "";
    const forumStamp = section === "discussions" && id ? "COALESCE((SELECT revision FROM forum_document_revisions WHERE topic_id=?1),0)" :
      section === "users" ? "d.profile_sources_revision || '/' || d.forum_revision || '/' || COALESCE((SELECT revision FROM profile_page_revisions WHERE user_id=?1),0)" :
      !section || section === "explore" || section === "discussions" ? "d.forum_revision" : "0";
    const started = Date.now();
    const home = !section || section === "explore";
    const revision = (section === "games" && !id) || home ? "d.revision || '/' || d.library_revision" :
      ((section === "discussions" && id) || (section === "characters" && !id)) ? "d.shared_display_revision" : "d.revision";
    const state = await this.env.DB.prepare(`SELECT ${revision} AS revision,c.revision AS catalog,t.revision AS taxonomy,${forumStamp} AS forum
      FROM public_document_revision d,public_catalog_revision c,character_index_revision t
      WHERE d.id=1 AND c.id=1 AND t.id=1${visible}`)
      .bind(...(id ? [id] : [])).first<{ revision: string | number; catalog: number; taxonomy: number; forum: string | number }>();
    const gateMs = Date.now() - started;
    const render = async () => {
      if (import.meta.env.PROD && state && !url.search) {
        if (!id && section !== "games" && section !== "discussions") {
          const { renderIndex } = await import("./astro-documents");
          return renderIndex(runtime, url.pathname);
        }
        if (url.pathname === `/${section}/${id}` && (section === "games" || section === "characters" || section === "creators")) {
          const { renderDetail } = await import("./astro-documents");
          const document = await renderDetail(runtime, section, String(id));
          if (document) return document;
        }
      }
      return applicationDocument(runtime);
    };
    if (!state) return render();

    // Anonymous homepage draws also change at UTC midnight.
    const day = home || (section === "discussions" && !id) ? Math.floor(Date.now() / 86400000) : 0;
    const version = [runtime.publicDocumentVersion, state.revision, section === "discussions" ? 0 : state.catalog,
      state.taxonomy, day].join("/");
    if (home) runtime.homeWorksVersion = version;
    const stamp = version + "/" + state.forum;
    const key = `public-html/v1/${runtime.uiLocale}${url.pathname.replace(/\/$/, "")}${url.search ? "/variants/" + encodeURIComponent(url.search.slice(1)) : ""}/index.html`;
    const saved = await this.ctx.storage.get<DocumentState>("document");
    if (saved?.stamp === stamp && await this.countsMatch(runtime, saved, section === "games" && !id)) {
      const readStarted = Date.now();
      const object = await runtime.bucket.get(key, { onlyIf: { etagMatches: saved.etag } }).catch(() => null);
      if (object && "body" in object) {
        const headers = new Headers(saved.headers);
        headers.append("Server-Timing", `public-document;desc=HIT, public-gate;dur=${gateMs}, public-object;dur=${Date.now() - readStarted}`);
        return new Response(object.body, { headers });
      }
    }

    let task = this.rendering?.stamp === stamp ? this.rendering.task : undefined;
    const coalesced = !!task;
    if (!task) {
      runtime.publicCounts = new Map();
      task = this.renderDocument(runtime, key, stamp, render);
      this.rendering = { stamp, task };
    }
    try {
      const rendered = await task;
      const headers = new Headers(rendered.headers);
      headers.append("Server-Timing", `public-document;desc=${coalesced ? "COALESCED" : "MISS"}, public-gate;dur=${gateMs}`);
      return new Response(rendered.bytes, { headers, status: rendered.status });
    } finally {
      if (this.rendering?.task === task) this.rendering = undefined;
    }
  }

  private async countsMatch(runtime: AppRuntime, saved: DocumentState, catalog: boolean) {
    if (catalog && saved.counters.length) {
      const plays = saved.counters.filter(row => row.kind === "play");
      const live = await liveCatalogCounts(runtime, Object.fromEntries(plays.map(row => [row.id, row.fallback])));
      return saved.counters.every(row => (row.kind === "play" ? live.plays : live.views)[row.id] === row.count);
    }
    for (const kind of ["play", "work", "topic"] as const) {
      const refs = saved.counters.filter(row => row.kind === kind);
      if (!refs.length) continue;
      const live = await viewCounts(runtime, kind, refs.map(row => row.id), Object.fromEntries(refs.map(row => [row.id, row.fallback])));
      if (refs.some(row => live[row.id] !== row.count)) return false;
    }
    return true;
  }

  private async renderDocument(runtime: AppRuntime, key: string, stamp: string, render: () => Promise<Response>): Promise<Rendered> {
    const renderStarted = Date.now();
    const response = await render();
    const bytes = await response.arrayBuffer(), headers = Array.from(response.headers.entries());
    const renderMs = Date.now() - renderStarted;
    if (!runtime.temporaryPlayIdentity && response.status === 200 && response.headers.get("Content-Type")?.startsWith("text/html") &&
        !response.headers.has("Set-Cookie") && !response.headers.has("Vary")) {
      try {
        const object = await runtime.bucket.put(key, bytes, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
        await this.ctx.storage.put<DocumentState>("document", {
          stamp, etag: object.etag, headers, counters: [...runtime.publicCounts!.values()],
        });
      } catch (error) { console.error("Public document store failed", error); }
    }
    return { bytes, status: response.status, headers: [...headers, ["Server-Timing", `public-render;dur=${renderMs}`]] };
  }
}
