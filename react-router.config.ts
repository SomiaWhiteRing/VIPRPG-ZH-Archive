import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
  routeDiscovery: { mode: "initial" },
  async buildEnd({ reactRouterConfig }) {
    const { buildCatalogShells } = await import("./scripts/build-catalog-shells.mjs");
    await buildCatalogShells(reactRouterConfig.buildDirectory);
  },
} satisfies Config;
