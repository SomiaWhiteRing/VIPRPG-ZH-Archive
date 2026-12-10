import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
  routeDiscovery: { mode: "initial" },
  async buildEnd({ reactRouterConfig }) {
    const { buildGamesShells } = await import("./scripts/build-games-shells.mjs");
    await buildGamesShells(reactRouterConfig.buildDirectory);
  },
} satisfies Config;
