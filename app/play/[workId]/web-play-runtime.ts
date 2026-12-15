import { requestJsonValue, requestOk } from "@/lib/ui/api-response";
import { UiFeedbackError } from "@/lib/i18n/feedback";
import type { WebPlayMetadata } from "./web-play-types";

const cacheName = "web-play-easyrpg-v1";
type Part = { size: number; sha256: string };
type Entry = Part & { parts: Part[] };
type Asset = { name: string; parts: Part[]; key: string; size: number };
export type RuntimePlan = { assets: Asset[]; bytes: number; files: number };

// Share the existing root registration with push. Never request notification permission here.
let registration: Promise<ServiceWorkerRegistration> | undefined;

export async function planRuntime(metadata: WebPlayMetadata, signal: AbortSignal): Promise<RuntimePlan> {
  const plan: RuntimePlan = { assets: [], files: 0, bytes: 0 };
  if (!("serviceWorker" in navigator) || !("caches" in window)) return plan;
  registration ??= navigator.serviceWorker.register("/notification-sw.js", { scope: "/", updateViaCache: "none" })
    .catch(error => { registration = undefined; throw error; });
  await registration;
  await navigator.serviceWorker.ready;
  signal.throwIfAborted();
  const cache = await caches.open(cacheName);
  const source = `/play/runtime/android/v1/web-${metadata.easyRpgRuntimeVersion}.json`;
  const cached = await cache.match(source);
  const manifest: { version: string; files: Record<string, Entry> } = cached
    ? JSON.parse(await cached.text())
    : await requestJsonValue(source, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  if (manifest.version !== metadata.easyRpgRuntimeVersion) throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");

  // Match the runtime entry point's JSPI selection. Movie and export modules remain lazy.
  const engine = typeof Reflect.get(WebAssembly, "promising") === "function" &&
    typeof Reflect.get(WebAssembly, "Suspending") === "function"
    ? "easyrpg-player" : "easyrpg-player-asyncify";
  const names = ["index.js", "player-worker.js", "player-audio-worker.js", "player-audio.js",
    "player-files.js", engine + ".js", engine + ".wasm", "easyrpg-player.data"];
  if (metadata.netplayEndpoint && !metadata.netplaySpaces && !metadata.gyokuroLegacyEndpoint) names.push("game-services.js");

  const keys = new Set((await cache.keys()).map(request => request.url));
  for (const name of names) {
    const entry = manifest.files[name];
    if (!entry || !Number.isSafeInteger(entry.size) || entry.size <= 0 || !/^[a-f0-9]{64}$/.test(entry.sha256))
      throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");
    if (!Array.isArray(entry.parts) || !entry.parts.length || entry.parts.some(part =>
      !Number.isSafeInteger(part.size) || part.size <= 0 || !/^[a-f0-9]{64}$/.test(part.sha256)))
      throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");
    // Use the release manifest's existing content ID across versioned directories.
    const key = location.origin + "/play/runtime/easyrpg/content/" + entry.sha256;
    if (keys.has(key)) continue;
    const bytes = entry.parts.reduce((sum, part) => sum + part.size, 0);
    plan.assets.push({ name, key, size: entry.size, parts: entry.parts });
    plan.bytes += bytes;
    plan.files++;
  }
  if (!cached) await cache.put(source, new Response(JSON.stringify(manifest)));
  return plan;
}

export async function installRuntime(plan: RuntimePlan, signal: AbortSignal,
  progress: (bytes: number, files: number) => void) {
  const cache = await caches.open(cacheName);
  const stop = new AbortController();
  const transfer = AbortSignal.any([signal, stop.signal]);
  const parts = plan.assets.flatMap(asset => asset.parts);
  const pending: Promise<Uint8Array<ArrayBuffer>[]>[] = [];
  let next = 0;
  let bytes = 0, files = 0, lastUpdate = 0;
  async function download(part: Part) {
    const response = await requestOk(`/play/runtime/android/v1/parts/${part.sha256}.bin`, { signal: transfer });
    if (!response.body) throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      transfer.throwIfAborted();
      chunks.push(chunk.value);
      size += chunk.value.byteLength;
      bytes += chunk.value.byteLength;
      if (performance.now() - lastUpdate >= 80) {
        lastUpdate = performance.now();
        progress(bytes, files);
      }
    }
    if (size !== part.size) throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");
    return chunks;
  }
  try {
    for (const asset of plan.assets) {
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      for (let i = 0; i < asset.parts.length; i++) {
        transfer.throwIfAborted();
        // The manifest uses 1 MiB parts. Receive ahead across file boundaries,
        // but consume in wire order and only retain two extra parts.
        while (pending.length < 3 && next < parts.length) {
          pending.push(download(parts[next++]).catch(error => {
            stop.abort(error);
            return [];
          }));
        }
        const part = await pending.shift()!;
        transfer.throwIfAborted();
        chunks.push(...part);
      }
      progress(bytes, files);
      const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"));
      const body = await new Response(stream).blob();
      if (body.size !== asset.size) throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");
      const type = asset.name.endsWith(".js") ? "text/javascript"
        : asset.name.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
      transfer.throwIfAborted();
      await cache.put(asset.key, new Response(body, { headers: { "Content-Type": type } }));
      progress(bytes, ++files);
    }
  } finally {
    stop.abort();
  }
}
