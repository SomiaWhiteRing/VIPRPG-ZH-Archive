import { DEFAULT_COLOR_THEME } from "@/lib/account-preferences";
import { stringify } from "devalue";
import { HttpError } from "@/lib/http";
import { createStaticHandler, isRouteErrorResponse, RouterContextProvider, type RouteObject, type LoaderFunction, type ActionFunction } from "react-router";
import pages, { type PageRoute } from "../routes";
import { runtimeContext } from "./router-context";
import type { AppRuntime } from "./runtime";

const sources = import.meta.glob<{ loader: LoaderFunction; action?: ActionFunction }>(
  "/app/**/{root,not-found,page,layout,days,detail}.server.ts",
);

function handlers({ id, children, ...path }: PageRoute): RouteObject {
  const source = sources[`/app/${id}.server.ts`];
  return {
    id, ...path, children: children?.map(handlers),
    lazy: source && (async () => {
      const { loader, action } = await source();
      return { loader, action };
    }),
  } as RouteObject;
}
const routes = createStaticHandler(pages.map(handlers));

export async function renderApplication(runtime: AppRuntime) {
  let request = runtime.request;
  const url = new URL(request.url);
  const navigation = url.pathname.endsWith(".data");
  const context = new RouterContextProvider();
  context.set(runtimeContext, runtime);

  if (url.pathname === "/admin/windy-errors/export" && request.method === "GET") {
    const { loader } = await import("../admin/windy-errors/export");
    try { return await loader({ request, context, params: {}, url, pattern: url.pathname }); }
    catch (error) {
      if (error instanceof Response) return error;
      throw error;
    }
  }
  const selected = navigation && url.searchParams.get("_routes")?.split(",");
  if (navigation) {
    url.pathname = url.pathname === "/_root.data" ? "/" : url.pathname.slice(0, -5);
    url.searchParams.delete("_routes");
    request = new Request(url, request);
    runtime.request = request;
  }
  const result = await routes.query(request, {
    requestContext: context, skipRevalidation: navigation, skipLoaderErrorBubbling: true,
    filterMatchesToLoad: selected ? match => selected.includes(match.route.id) : undefined,
  });
  if (result instanceof Response) {
    const target = result.headers.get("Location");
    if (navigation && target) {
      const headers = new Headers(result.headers);
      headers.delete("Location");
      headers.set("Content-Type", "application/json");
      return new Response(stringify({ redirect: target }), { headers });
    }
    return result;
  }
  const headers = new Headers();
  for (const source of [...Object.values(result.loaderHeaders), ...Object.values(result.actionHeaders)]) {
    for (const cookie of source.getSetCookie()) headers.append("Set-Cookie", cookie);
  }
  const { loaderData, actionData, errors } = result;
  // Layouts with no loader already have everything needed for hydration.
  for (const { route } of result.matches) loaderData[route.id] ??= null;
  const failed = errors && Object.keys(errors)[0];
  const error = failed && errors[failed];
  const status = error instanceof HttpError ? error.status : result.statusCode;
  if (error && !isRouteErrorResponse(error) && !(error instanceof HttpError)) console.error("Page loader failed", error);
  const failure = failed ? { id: failed, status, data: isRouteErrorResponse(error) ? error.data : null } : null;
  if (navigation) {
    const index = loaderData["characters/page"];
    if (index?.stamp && request.headers.get("X-Character-Index") === index.stamp)
      loaderData["characters/page"] = { ...index, data: null };
    headers.set("Content-Type", "application/json");
    return new Response(stringify({ loaderData, actionData, failure }), { status, headers });
  }
  if (request.method === "HEAD") return new Response(null, { status, headers });

  // Only the matched page data enters the document. API requests and data-only
  // navigations do not initialize the Astro renderer.
  const { default: frames } = await import("virtual:astro-static");
  const state = { loaderData, actionData, failure, path: url.pathname + url.search, locale: runtime.uiLocale };
  const root = loaderData.root as Awaited<ReturnType<typeof import("../root.server").loader>> | undefined;
  const scene = (url.pathname === "/sea" || url.pathname === "/sea/") && !failure && root && !root.embedded;
  const html = scene
    ? frames[`${runtime.uiLocale}/scene`].replace(/__PAGE_(THEME|STATE)__/g,
      (_, slot) => slot === "THEME" ? root.session?.preferences.colorTheme ?? DEFAULT_COLOR_THEME : stringify(state))
    : await (await import("virtual:astro-documents")).renderPage(frames.frame, state);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Server-Timing", scene ? "astro;desc=scene" : "astro;desc=application");
  return new Response(html, { status, headers });
}
