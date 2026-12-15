import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import { fileURLToPath } from "node:url";
import { styleNamespace } from "./scripts/style-namespace.mjs";
import { zh } from "./lib/i18n/messages/zh-Hans.ts";

// Hono owns the request, bindings and authorization. Astro only renders the
// document selected by the Worker, without a second Worker or a network hop.
const name = "viprpg-documents";
export default defineConfig({
  srcDir: "./documents",
  publicDir: "./documents/public",
  outDir: "./.astro/site",
  output: "server",
  build: { assets: "_astro", inlineStylesheets: "never" },
  image: { service: { entrypoint: "astro/assets/services/noop" } },
  integrations: [react()],
  adapter: {
    name,
    hooks: {
      "astro:config:done"({ setAdapter }) {
        setAdapter({
          name,
          entrypointResolution: "auto",
          serverEntrypoint: new URL("./documents/entry.mjs", import.meta.url),
          supportedAstroFeatures: { serverOutput: "stable", staticOutput: "stable", hybridOutput: "stable", sharpImageService: "unsupported" },
        });
      },
    },
  },
  vite: {
    plugins: [styleNamespace(), {
      name: "browser-locale",
      enforce: "pre",
      load(id) {
        if (this.environment.name === "client" && id.replaceAll("\\", "/").endsWith("/lib/i18n/dictionaries.ts"))
          return 'export * from "./dictionaries.browser";';
      },
    }, {
      name: "browser-boundary",
      transform(_, id, options) {
        if (!options?.ssr && /[/\\\\]\.server[/\\\\]|\.server\.tsx?$/.test(id)) this.error("Server module in browser graph: " + id);
      },
    }],
    worker: {
      plugins: () => [{
        name: "worker-message-fallbacks",
        enforce: "pre",
        load(id) {
          if (!id.replaceAll("\\", "/").endsWith("/lib/i18n/dictionaries.ts")) return;
          // UI threads translate the key and arguments. Retain the domain's default
          // text for old drafts, diagnostics and upload failure records.
          const entry = this.environment.config.bundleChain.at(-1);
          const domain = entry?.endsWith("upload-worker.ts") ? "upload."
            : entry?.endsWith("web-play-install-worker.ts") ? "play."
            : entry?.endsWith("image-process.worker.ts") ? "image." : null;
          if (!domain) return;
          const messages = Object.fromEntries(Object.entries(zh).filter(([key]) =>
            key.startsWith(domain) || key.startsWith("core.request.") || key.startsWith("core.form.") ||
            (domain === "image." ? key.startsWith("forum.image.") : key.startsWith("archive."))));
          return `export const fallbackLocale = "zh-Hans";
            export const dictionaries = { "zh-Hans": ${JSON.stringify(messages)} };`;
        },
      }, {
        name: "upng-worker-pako",
        enforce: "pre",
        transform(code, id) {
          if (!id.replaceAll("\\", "/").endsWith("/upng-js/UPNG.js")) return;
          // UPNG 2.1.0 probes the runtime require global even after bundling its
          // pako import. Workers have neither require nor the window.pako fallback.
          const loader = 'if (typeof require == "function") {pako = require("pako");}  else {pako = window.pako;}';
          if (!code.includes(loader))
            this.error("UPNG dependency loader changed; review the Worker adapter.");
          return { code: code.replace(loader, 'pako = require("pako");'), map: null };
        },
      }],
    },
    resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  },
});
