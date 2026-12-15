import { spawnSync } from "node:child_process";
import { cpSync, existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import { parseArgs } from "node:util";
import { readConfig, selectDeployment, validateDeployment, validateIsolation, deploymentSummary, confirmProduction } from "./deployment-config.mjs";
import { buildAndroidPlayer } from "./build-android-player.mjs";
import { buildCatalogShells } from "./build-catalog-shells.mjs";

const [command = "dev", ...args] = process.argv.slice(2);
const { values, positionals } = parseArgs({ args, strict: false, allowPositionals: true, options: {
  env: { type: "string" }, plan: { type: "boolean" }, confirm: { type: "string" },
  "apply-migrations": { type: "boolean" },
} });
const environment = values.env;
if (environment !== undefined && !["staging", "production"].includes(environment))
  throw new Error("Choose --env staging or --env production");
const env = { ...process.env, ASTRO_TELEMETRY_DISABLED: "1", CLOUDFLARE_ENV: environment === "staging" ? "staging" : "" };
function run(cli, params) {
  const result = spawnSync(process.execPath, [resolve(cli), ...params], { env, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
async function buildSite() {
  run("node_modules/astro/bin/astro.mjs", ["build"]);
  run(vite, ["build"]);
  cpSync(".astro/site/client/_astro", "build/client/_astro", { recursive: true });
  await buildCatalogShells("build");
}
const vite = "node_modules/vite/bin/vite.js";
const passthrough = args.filter((arg) => !arg.startsWith("--env="));
const environmentIndex = passthrough.indexOf("--env");
if (environmentIndex >= 0) passthrough.splice(environmentIndex, 2);
if (command === "dev") {
  await buildAndroidPlayer(resolve("public"));
  run("node_modules/astro/bin/astro.mjs", ["build"]);
  run(vite, ["dev", ...passthrough]);
}
else if (command === "build" || command === "preview") {
  await buildSite();
  await buildAndroidPlayer(resolve("build/client"));
  if (command === "preview") run(vite, ["preview", ...passthrough]);
} else if (command === "deploy") {
  if (positionals.length || Object.keys(values).some((key) => !["env", "plan", "confirm", "apply-migrations"].includes(key)))
    throw new Error("Deploy accepts only --env, --plan, --confirm and --apply-migrations");
  const config = readConfig();
  const target = validateDeployment(selectDeployment(config, environment), environment);
  validateIsolation(config);
  const summary = deploymentSummary(target, environment);
  console.log(JSON.stringify({ ...summary, applyMigrations: values["apply-migrations"] === true }, null, 2));
  if (!values.plan) {
    if (environment === "production") {
      const status = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8", windowsHide: true });
      if (status.status !== 0 || status.stdout.trim()) throw new Error("Commit the production candidate before deploying");
    }
    await buildSite();
    // Vite has already selected the environment; never append another --env here.
    env.CLOUDFLARE_ENV = "";
    const built = readConfig("build/server/wrangler.json");
    validateDeployment(built, environment, "build/server");
    if (JSON.stringify(deploymentSummary(built, environment)) !== JSON.stringify(summary))
      throw new Error("Built Worker resources differ from the selected deployment");
    // Open tabs still import chunks by their original fingerprint after a release.
    const history = resolve(`output/astro-history-${environment}`);
    const previous = Array.from({ length: 4 }, (_, i) => resolve(history, String(i)));
    for (const directory of previous) {
      if (existsSync(directory)) cpSync(directory, "build/client/_astro", { recursive: true, force: false });
    }
    await buildAndroidPlayer(resolve("build/server", built.assets.directory), target.vars.APP_ORIGIN);
    if (environment === "production") {
      run("scripts/production-migrations.mjs", ["--plan"]);
      await confirmProduction(values.confirm, values["apply-migrations"] ? "Deploy production and apply pending migrations" : "Deploy production code only");
      run("scripts/production-migrations.mjs", values["apply-migrations"] ? ["--apply", "--confirm", "viprpg.org"] : ["--verify"]);
    } else if (values["apply-migrations"]) {
      run("node_modules/wrangler/bin/wrangler.js", ["d1", "migrations", "apply", "DB", "--remote", "--env", "staging", "--config", "wrangler.jsonc"]);
    }
    const secrets = environment === "production" && process.env.NETPLAY_HK_SECRETS_FILE;
    const images = {
      name: summary.publicImages.worker,
      main: relative(resolve("build"), resolve("worker/public-images.ts")),
      compatibility_date: "2026-12-01", workers_dev: false, preview_urls: false,
      cache: { enabled: true }, images: { binding: "IMAGES" }, observability: target.observability,
      vars: { APP_ORIGIN: target.vars.APP_ORIGIN, SITE_NOINDEX: target.vars.SITE_NOINDEX },
      d1_databases: target.d1_databases.map(({ binding, database_name, database_id }) => ({ binding, database_name, database_id })),
      r2_buckets: target.r2_buckets,
      services: [{ binding: "SITE", service: target.name }],
    };
    const imageConfig = "build/public-images.json";
    const wrangler = "node_modules/wrangler/bin/wrangler.js";
    // Provision the purge RPC before the main site can reserve a blob for GC.
    // The more specific image route is activated only after both versions exist.
    writeFileSync(imageConfig, JSON.stringify(images));
    run(wrangler, ["deploy", "--config", imageConfig]);
    built.services = [...(built.services ?? []), { binding: "PUBLIC_IMAGE_CACHE", service: images.name }];
    writeFileSync("build/server/wrangler.json", JSON.stringify(built));
    run(wrangler, ["deploy", "--config", "build/server/wrangler.json",
      ...(secrets ? ["--secrets-file", secrets] : [])]);
    // Snapshot only the current graph so older generations actually expire.
    rmSync(previous.at(-1), { recursive: true, force: true });
    for (let i = previous.length - 1; i > 0; i--) {
      if (existsSync(previous[i - 1])) renameSync(previous[i - 1], previous[i]);
    }
    cpSync(".astro/site/client/_astro", previous[0], { recursive: true });
    writeFileSync(imageConfig, JSON.stringify({ ...images, routes: [{
      pattern: summary.publicImages.route, zone_name: "viprpg.org",
    }] }));
    run(wrangler, ["triggers", "deploy", "--config", imageConfig]);
  }
} else throw new Error(`Unknown app command: ${command}`);
