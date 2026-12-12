import { stringify } from "devalue";
import { HttpError } from "@/lib/http";
import { createStaticHandler, isRouteErrorResponse, RouterContextProvider, type RouteObject, type LoaderFunction, type ActionFunction } from "react-router";
import pages, { type PageRoute } from "../routes";
import { runtimeContext } from "./router-context";
import type { AppRuntime } from "./runtime";

const sources = import.meta.glob<{ loader: LoaderFunction; action?: ActionFunction }>(
  "/app/**/{root,not-found,page,layout,days,detail}.server.ts", { eager: true },
);

function handlers({ id, children, ...path }: PageRoute): RouteObject {
  const source = sources[`/app/${id}.server.ts`];
  return { id, ...path, loader: source?.loader, action: source?.action,
    children: children?.map(handlers) } as RouteObject;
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
    headers.set("Content-Type", "application/json");
    return new Response(stringify({ loaderData, actionData, failure }), { status, headers });
  }
  if (request.method === "HEAD") return new Response(null, { status, headers });

  // Only the matched page data enters the document. API requests and data-only
  // navigations do not initialize the Astro renderer.
  const { renderDocument } = await import("virtual:astro-documents");
  const response = await renderDocument(new Request(new URL("/application", url)), {
    data: { loaderData, actionData, failure, path: url.pathname + url.search, locale: runtime.uiLocale },
  });
  if (!response.ok) return response;
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Server-Timing", "astro;desc=application");
  return new Response(response.body, { status, headers });
}
