import { renderToReadableStream } from "react-dom/server";
import type { EntryContext } from "react-router";
import { ServerRouter, type RouterContextProvider } from "react-router";
import { runtimeContext } from "./.server/router-context";
import { sha256Hex } from "@/lib/sha256";

export default async function handleRequest(
  request: Request,
  status: number,
  headers: Headers,
  context: EntryContext,
  loadContext: RouterContextProvider,
) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  if (request.method === "HEAD") return new Response(null, { status, headers });
  const runtime = loadContext.get(runtimeContext);
  let snapshot: { key: string; revision: string } | undefined;
  if (runtime.publicDocumentVersion && status === 200 && !context.staticHandlerContext.errors &&
      !headers.has("Set-Cookie") && !headers.has("Vary")) {
    // Authorize and read live loader data first. Only identical public DTOs can
    // reuse markup and its matching React Router hydration payload.
    const key = `public-html/v1/${runtime.uiLocale}${new URL(request.url).pathname.replace(/\/$/, "")}/index.html`;
    const payload = JSON.stringify([runtime.publicDocumentVersion, context.staticHandlerContext.loaderData]);
    const revision = await sha256Hex(new TextEncoder().encode(payload));
    snapshot = { key, revision };
    const stored = await runtime.bucket.get(key).catch(() => null);
    if (stored?.customMetadata?.revision === revision) {
      await context.serverHandoffStream?.cancel().catch(() => undefined);
      headers.append("Server-Timing", "public-document;desc=HIT");
      return new Response(stored.body, { status, headers });
    }
    await stored?.body.cancel();
    headers.append("Server-Timing", "public-document;desc=MISS");
  }
  const body = await renderToReadableStream(
    <ServerRouter context={context} url={request.url} />,
    {
      signal: request.signal,
      onError(error) {
        console.error("SSR rendering failed", error);
        status = 500;
      },
    },
  );
  await body.allReady;
  const response = new Response(body, { status, headers });
  if (snapshot && status === 200) {
    const { key, revision } = snapshot;
    runtime.execution.waitUntil(response.clone().arrayBuffer().then(bytes => runtime.bucket.put(key, bytes, {
      customMetadata: { revision }, httpMetadata: { contentType: "text/html; charset=utf-8" },
    })).catch(error => console.error("Public document store failed", error)));
  }
  return response;
}
