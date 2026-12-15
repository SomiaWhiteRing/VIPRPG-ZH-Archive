import { WorkerEntrypoint } from "cloudflare:workers";
import { jsonError } from "../lib/http";
import { createRuntime } from "../app/.server/runtime";
import { readValidatedImage, streamValidatedImage } from "../app/.server/storage/work-images";
import { WORK_CARD_PREVIEW } from "../lib/image-format";

type ImageEnv = CloudflareEnv & { SITE: Fetcher; IMAGES: ImagesBinding };

// Only this Worker has front-of-Worker caching. The main site, authenticated
// responses and archive downloads keep their own delivery policies.
export default class PublicImages extends WorkerEntrypoint<ImageEnv> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/api\/media\/blobs\/([0-9a-f]{64})$/.exec(url.pathname);
    const card = url.search === WORK_CARD_PREVIEW;
    if (match && url.origin === this.env.APP_ORIGIN && (!url.search || card) && (request.method === "GET" || request.method === "HEAD")) {
      const hash = match[1];
      const published = await this.env.DB.prepare(`SELECT CASE WHEN ? AND size_bytes>=100000 THEN EXISTS(
          SELECT 1 FROM media_assets m JOIN work_media_assets a ON a.media_asset_id=m.id
          WHERE m.blob_sha256=blobs.sha256 AND a.role='cover'
        ) ELSE 0 END AS preview FROM blobs WHERE sha256=? AND status='active' AND public_at IS NOT NULL`)
        .bind(Number(card), hash).first<{ preview: number }>();
      if (published) {
        const runtime = createRuntime(request, this.env, this.ctx);
        let image;
        try {
          image = published.preview ? await readValidatedImage(runtime, hash) : await streamValidatedImage(runtime, hash);
        } catch (error) {
          const response = jsonError("Media blob fetch failed", error);
          response.headers.set("Cache-Control", "private, no-store");
          return response;
        }
        // Only a cold public cover needs decoding. Keep the original bytes for fallback.
        let preview: ArrayBuffer | undefined;
        if ("animated" in image && !image.animated && image.format !== "gif" && image.format !== "bmp") {
          try {
            const output = await this.env.IMAGES.input(new Response(image.body).body!)
              .transform({ width: 384, fit: "scale-down" }).output({ format: "image/webp", quality: 86 });
            const result = await output.response().arrayBuffer();
            if (result.byteLength && result.byteLength < image.size) preview = result;
          } catch (error) {
            console.warn("Cover preview unavailable", error);
          }
        }
        if (request.method === "HEAD" && image.body instanceof ReadableStream) await image.body.cancel();
        return new Response(request.method === "HEAD" ? null : preview ?? image.body, { headers: {
          "Content-Type": preview ? "image/webp" : image.contentType,
          "Content-Length": String(preview?.byteLength ?? image.size),
          "X-Content-Type-Options": "nosniff", ETag: preview ? `W/"card-384-v1-${hash}"` : `"blob-${hash}"`,
          ...(this.env.SITE_NOINDEX === "true" ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
          "Cache-Control": "public, max-age=3600, s-maxage=604800", "Cache-Tag": `image-${hash}`,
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
