import { WorkerEntrypoint } from "cloudflare:workers";
import { jsonError } from "../lib/http";
import { createRuntime } from "../app/.server/runtime";
import { streamValidatedImage } from "../app/.server/storage/work-images";

type ImageEnv = CloudflareEnv & { SITE: Fetcher };

// Only this Worker has front-of-Worker caching. The main site, authenticated
// responses and archive downloads keep their own delivery policies.
export default class PublicImages extends WorkerEntrypoint<ImageEnv> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/api\/media\/blobs\/([0-9a-f]{64})$/.exec(url.pathname);
    if (match && url.origin === this.env.APP_ORIGIN && !url.search && (request.method === "GET" || request.method === "HEAD")) {
      const hash = match[1];
      const published = await this.env.DB.prepare("SELECT 1 FROM blobs WHERE sha256=? AND status='active' AND public_at IS NOT NULL")
        .bind(hash).first();
      if (published) {
        const runtime = createRuntime(request, this.env, this.ctx);
        let image;
        try { image = await streamValidatedImage(runtime, hash); }
        catch (error) {
          const response = jsonError("Media blob fetch failed", error);
          response.headers.set("Cache-Control", "private, no-store");
          return response;
        }
        if (request.method === "HEAD") await image.body.cancel();
        return new Response(request.method === "HEAD" ? null : image.body, { headers: {
          "Content-Type": image.contentType, "Content-Length": String(image.size),
          "X-Content-Type-Options": "nosniff", ETag: `"blob-${hash}"`,
          ...(this.env.SITE_NOINDEX === "true" ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
          "Cache-Control": "public, max-age=0, s-maxage=604800, must-revalidate", "Cache-Tag": `image-${hash}`,
        } });
      }
    }
    const result = await this.env.SITE.fetch(request);
    const headers = new Headers(result.headers);
    headers.set("Cache-Control", "private, no-store");
    return new Response(result.body, { status: result.status, headers });
  }

  async purgeImage(hash: string) {
    if (!this.ctx.cache) throw new Error("Public image cache unavailable");
    const result = await this.ctx.cache.purge({ tags: [`image-${hash}`] });
    if (!result.success) throw new Error("Public image cache purge failed");
  }
}
