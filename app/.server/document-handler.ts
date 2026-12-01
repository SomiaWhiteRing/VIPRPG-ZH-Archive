import { createRequestHandler } from "react-router";

let productionRender: Promise<{ handler: ReturnType<typeof createRequestHandler>; version: string }> | undefined;
export function productionDocumentHandler() {
  return productionRender ??= import("virtual:react-router/server-build").then(build => ({
    handler: createRequestHandler(build, import.meta.env.MODE), version: build.assets.version,
  }));
}
