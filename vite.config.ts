import { relative } from "node:path";
import { spawnSync } from "node:child_process";
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createReadStream, readFileSync, readdirSync } from "node:fs";

import { styleNamespace } from "./scripts/style-namespace.mjs";

export default defineConfig({
  build: { outDir: "build" },
  // Astro has already built the browser graph. Exclude archived HTML and
  // reports under output/ from the development dependency scan.
  environments: { client: { optimizeDeps: { noDiscovery: true } } },
  define: { "import.meta.env.VITE_DOCUMENT_BUILD": JSON.stringify(randomUUID()) },
  plugins: [
    styleNamespace(),
    {
      name: "astro-documents",
      configureServer(server) {
        // Server loaders stay on Vite's normal development path. For changes
        // to templates or views regenerate both sides of the Astro document.
        let pending: ReturnType<typeof setTimeout>;
        server.watcher.on("change", file => {
          const path = relative(process.cwd(), file).replaceAll("\\", "/");
          if (!/^(?:app|lib|documents)\/.*\.(?:astro|[cm]?[jt]sx?|css)$/.test(path)
            || path.startsWith("app/.server/") || path.endsWith(".server.ts")) return;
          clearTimeout(pending);
          pending = setTimeout(() => {
            const build = spawnSync(process.execPath, ["node_modules/astro/bin/astro.mjs", "build"], {
              stdio: "inherit", windowsHide: true,
            });
            if (build.status === 0) void server.restart();
          }, 250);
        });
        server.middlewares.use("/_astro", (req, res, next) => {
          const asset = req.url?.match(/^\/([\w.-]+\.(js|css|wasm))$/);
          if (!asset) return next();
          const file = createReadStream(".astro/site/client/_astro/" + asset[1]);
          file.on("error", next);
          res.setHeader("Content-Type", asset[2] === "js" ? "text/javascript" : asset[2] === "css" ? "text/css" : "application/wasm");
          file.pipe(res);
        });
      },
      resolveId(id) {
        if (id === "virtual:astro-documents") return fileURLToPath(new URL("./.astro/site/server/entry.mjs", import.meta.url));
        if (id === "virtual:astro-static") return "\0" + id;
      },
      load(id) {
        if (id !== "\0virtual:astro-static") return;
        const documents: Record<string, string> = {};
        const root = ".astro/site/client/static";
        for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
          const key = name.replaceAll("\\", "/").match(/^(.+)\/index\.html$/)?.[1];
          if (key) documents[key] = readFileSync(`${root}/${name}`, "utf8");
        }
        for (const name of ["LANGUAGE", "THEME", "HEAD", "CONTENT", "STATE"]) {
          if (documents.frame?.split("__PAGE_" + name + "__").length !== 2)
            this.error("Invalid Astro document template slot: " + name);
        }
        return "export default " + JSON.stringify(documents);
      },
    },
    {
      name: "catalog-shell-modules",
      resolveId(id) {
        if (/^virtual:(?:games|tags|characters|creators|user-timeline|user-comments)-shells$/.test(id))
          return { id: `./${id.slice("virtual:".length)}.generated.mjs`, external: true };
      },
    },
    cloudflare({
      viteEnvironment: { name: "server" },
    }),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 3000,
    strictPort: false,
    watch: {
      // Offline seeds and local artifacts can contain tens of thousands of files.
      ignored: ["**/output/**", "**/.wrangler/**", "**/data/**"],
    },
  },
});
