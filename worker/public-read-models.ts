import { DurableObject } from "cloudflare:workers";
import { RouterContextProvider } from "react-router";
import { productionDocumentHandler } from "../app/.server/document-handler";
import { createRuntime, type AppRuntime } from "../app/.server/runtime";
import { runtimeContext } from "../app/.server/router-context";
import { buildPublicFilterSnapshot, type PublicFilterSnapshot } from "../app/.server/db/public-game-filter-index";
import { viewCounts } from "../app/.server/views/service";
import type { StatKind } from "../lib/view-stats";

type DocumentState = { stamp: string; etag: string; headers: [string, string][]; counters: { kind: StatKind; id: number; fallback: number; count: number }[] };
type Rendered = { bytes: ArrayBuffer; status: number; headers: [string, string][] };

export class PublicReadModels extends DurableObject<CloudflareEnv> {
  private catalog?: { revision: number; task: Promise<PublicFilterSnapshot> };
  private rendering?: { stamp: string; task: Promise<Rendered> };

  async filterIndex(revision: number) {
    if (this.catalog?.revision === revision) return this.catalog.task;
    const task = this.readFilterIndex(revision);
    this.catalog = { revision, task };
    try { return await task; }
    catch (error) {
      if (this.catalog?.task === task) this.catalog = undefined;
      throw error;
    }
  }

  private async readFilterIndex(revision: number) {
    const bucket = this.env.ARCHIVE_BUCKET, key = "public-index/v1/game-filters.json";
    const stored = await bucket.get(key).catch(() => null);
    if (stored?.customMetadata?.revision === String(revision)) return stored.json<PublicFilterSnapshot>();
    await stored?.body.cancel();
    const snapshot = await buildPublicFilterSnapshot(this.env.DB);
    await bucket.put(key, JSON.stringify(snapshot), { customMetadata: { revision: String(snapshot.revision) } })
      .catch(error => console.error("Public filter index store failed", error));
    return snapshot;
  }

  async fetch(request: Request) {
    const url = new URL(request.url);
    const route = /^\/(games|creators|characters)\/([1-9]\d*)(\/works)?$/.exec(url.pathname);
    if (url.origin !== this.env.APP_ORIGIN || url.search || request.method !== "GET" ||
        request.headers.has("Cookie") || request.headers.has("Authorization") ||
        (route ? route[3] && route[1] !== "characters" : !["/", "/explore"].includes(url.pathname)))
      return new Response(null, { status: 404 });
    const runtime = createRuntime(request, this.env, this.ctx);
    runtime.publicDocumentVersion = import.meta.env.VITE_DOCUMENT_BUILD;
    const source = route?.[1] === "games" ? "public_works" : route?.[1] === "creators" ? "creators" : "characters";
    const visible = route ? ` AND EXISTS(SELECT 1 FROM ${source} WHERE id=?${source === "creators" ? " AND public_at IS NOT NULL" : ""})` : "";
    const started = Date.now();
    const state = await this.env.DB.prepare(`SELECT d.revision,c.revision AS catalog,t.revision AS taxonomy,d.forum_revision AS forum
      FROM public_document_revision d,public_catalog_revision c,character_index_revision t
      WHERE d.id=1 AND c.id=1 AND t.id=1${visible}`)
      .bind(...(route ? [Number(route[2])] : [])).first<{ revision: number; catalog: number; taxonomy: number; forum: number }>();
    const gateMs = Date.now() - started;
    const render = async () => {
      const context = new RouterContextProvider();
      context.set(runtimeContext, runtime);
      const { handler } = await productionDocumentHandler();
      return handler(request, context);
    };
    if (!state) return render();

    // Anonymous homepage draws also change at UTC midnight.
    const stamp = [runtime.publicDocumentVersion, state.revision, state.catalog, state.taxonomy, route ? 0 : state.forum, route ? 0 : Math.floor(Date.now() / 86400000)].join("/");
    const key = `public-html/v1/${runtime.uiLocale}${url.pathname.replace(/\/$/, "")}/index.html`;
    const saved = await this.ctx.storage.get<DocumentState>("document");
    if (saved?.stamp === stamp && await this.countsMatch(runtime, saved)) {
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

  private async countsMatch(runtime: AppRuntime, saved: DocumentState) {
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
    if (response.status === 200 && response.headers.get("Content-Type")?.startsWith("text/html") &&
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
