import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Miniflare } from "miniflare";
import { UI_LOCALES } from "../lib/i18n/locale.ts";
import { encodeDocumentShellName } from "../worker/document-shell-name.ts";
import { getSiteAnalyticsConfig } from "../app/.server/analytics.ts";

export async function buildCatalogShells(buildDirectory) {
  const server = resolve(buildDirectory, "server");
  const config = JSON.parse(readFileSync(join(server, "wrangler.json"), "utf8"));
  const { APP_ORIGIN, SITE_NOINDEX, GA_MEASUREMENT_ID, GA_GATEWAY_PATH, GA_ENABLED } = config.vars;
  const publicVars = { APP_ORIGIN, SITE_NOINDEX, GA_MEASUREMENT_ID, GA_GATEWAY_PATH, GA_ENABLED };
  const analytics = getSiteAnalyticsConfig({ env: publicVars, origin: APP_ORIGIN, request: new Request(APP_ORIGIN) });
  const routes = {
    games: "/games?sort=title",
    tags: "/tags?tag=template&sort=title",
    characters: "/characters/1/works?sort=release",
    creators: "/creators/1/works?sort=release",
    "user-timeline": "/users/1/timeline?kind=status",
    "user-comments": "/users/1/comments?kind=work",
  };
  const subjectName = "VIPRPG_BUILD_SUBJECT_NAME_078FA2";
  const subjectSlot = encodeDocumentShellName(subjectName);
  const modules = {};
  for (const file of readdirSync(server, { recursive: true })) {
    const name = file.replaceAll("\\", "/");
    if (!/\.(?:m?js|wasm)$/.test(name)) continue;
    modules[name] = { type: name.endsWith(".wasm") ? "wasm" : "esm", contents: readFileSync(join(server, file)) };
  }
  // Render with the finished server and client manifests. Only this isolated
  // instance has an empty shell module and only public configuration bindings.
  const shells = Object.fromEntries(Object.keys(routes).map(route => [route, {}]));
  for (const route of Object.keys(routes)) {
    modules[`${route}-shells.generated.mjs`] = { type: "esm", contents: "export const shells = {};" };
  }
  // Only the isolated builder supplies a synthetic D1 entity.
  modules["render-catalog-shell.mjs"] = { type: "esm", contents: `
    import site from "./${config.main}";
    const DB = { withSession(mode) {
      if (mode !== "first-primary") throw new Error("Unexpected D1 session in catalog shell build");
      return { prepare(sql) {
        if (sql !== "SELECT ch.primary_name AS name FROM characters ch WHERE ch.id=?" &&
            sql !== "SELECT COALESCE(NULLIF(ch.original_name,''),ch.primary_name) AS name FROM characters ch WHERE ch.id=?" &&
            sql !== "SELECT name FROM creators WHERE id=? AND public_at IS NOT NULL" &&
            sql !== "SELECT display_name FROM users WHERE id=? AND status IN ('active','deleted')" &&
            sql !== "SELECT display_name FROM users WHERE id=? AND status IN ('active','deleted') AND profile_show_comments=1")
          throw new Error("Unexpected SQL in catalog shell build: " + sql);
        return { bind() { return { first: () => ${JSON.stringify(subjectName)} }; } };
      } };
    } };
    export default { fetch(request, env, ctx) {
      return site.fetch(request, { ...env, DB }, ctx);
    } };
  ` };
  for (const enabled of analytics ? [false, true] : [false]) {
    const vars = { ...publicVars, GA_ENABLED: String(enabled) };
    const runner = new Miniflare({ cf: false, workers: [{ config: {
      type: "worker", name: "render-catalog-shell", compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags, manifest: { mainModule: "render-catalog-shell.mjs", modules },
      env: Object.fromEntries(Object.entries(vars).filter(([, value]) => value !== undefined)
        .map(([name, value]) => [name, { type: "text", value }])),
    } }] });
    try {
      for (const [route, pathname] of Object.entries(routes)) {
        const hasSubject = route !== "games" && route !== "tags";
        for (const locale of Object.keys(UI_LOCALES)) {
          for (const lang of [null, locale]) {
            const url = new URL(pathname, APP_ORIGIN);
            if (lang) url.searchParams.set("lang", lang);
            const headers = { "Accept-Language": locale };
            const response = await runner.dispatchFetch(url.href, { headers });
            const html = await response.text();
            if (response.status !== 200 || response.headers.has("Set-Cookie") ||
                !html.includes(`<html lang="${locale}"`) ||
                (route === "games" && !html.includes('name="robots" content="noindex, follow"')) ||
                !html.includes('id="page-state"') || html.includes('name="viprpg-edge-context"') !== enabled)
              throw new Error(`Invalid anonymous ${route} shell for ${locale} (lang=${lang}, analytics=${enabled})`);
            const key = JSON.stringify([locale, lang, enabled ? GA_MEASUREMENT_ID : null, enabled ? GA_GATEWAY_PATH : null]);
            if (hasSubject) {
              const parts = html.replace(/<title>[^<]*<\/title>/, "<title></title>").split(subjectSlot);
              if (parts.length < 2 || !/id="page-state">[^<]*$/.test(parts[0]))
                throw new Error(`Invalid hydration name slot for ${route} (${locale})`);
              shells[route][key] = parts;
            } else {
              shells[route][key] = html;
            }
          }
        }
      }
    } finally {
      await runner.dispose();
    }
  }
  for (const route of Object.keys(routes)) {
    writeFileSync(join(server, `${route}-shells.generated.mjs`), `export const shells = ${JSON.stringify(shells[route])};\n`);
  }
}
