import { renderToReadableStream } from "react-dom/server";
import type { EntryContext } from "react-router";
import { Outlet, ServerRouter } from "react-router";
import { type ReactNode } from "react";
import { UiLocaleContext } from "@/lib/i18n/react";
import { parseUiLocale } from "@/lib/i18n/locale";
import { isFilteredGameList } from "@/lib/crawl-policy";
import type { loader as rootLoader } from "./root";
import type { loader as gamesLoader } from "./games/page";

// Only immutable layout bytes are shared. Filters, display names and the Router's
// hydration stream are generated from the authorized loaders on every request.
const emptyShells = new Map<string, { before: string; after: string; close: string }>();
const slot = '<template data-library-slot=""></template>';
function LibrarySlot() { return <template data-library-slot="" />; }

export default async function handleRequest(
  request: Request,
  status: number,
  headers: Headers,
  context: EntryContext,
) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  if (request.method === "HEAD") return new Response(null, { status, headers });
  const url = new URL(request.url);
  const data = context.staticHandlerContext.loaderData;
  const root = data.root as Awaited<ReturnType<typeof rootLoader>> | undefined;
  const leaf = context.staticHandlerContext.matches.at(-1)?.route.id;
  const games = leaf === "games/page" ? data[leaf] as Awaited<ReturnType<typeof gamesLoader>> : undefined;
  if (import.meta.env.PROD && status === 200 && request.method === "GET" && url.pathname === "/games" &&
      root && !root.session && !root.embedded && !request.headers.has("Cookie") && !request.headers.has("Authorization") &&
      games?.publicEmpty && games.page === 1 && isFilteredGameList(url.searchParams) && leaf) {
    const locale = root.uiLocale;
    const key = `${context.manifest.version}/${locale}/${parseUiLocale(url.searchParams.get("lang")) ?? ""}`;
    let shell = emptyShells.get(key);
    const cached = !!shell;
    if (!shell) {
      const templateContext: EntryContext = { ...context, serverHandoffStream: undefined, renderMeta: {},
        staticHandlerContext: { ...context.staticHandlerContext },
        routeModules: { ...context.routeModules, [leaf]: { ...context.routeModules[leaf], default: LibrarySlot } } };
      const template = await renderToReadableStream(<ServerRouter context={templateContext} url={request.url} />);
      const html = await new Response(template).text();
      const position = html.indexOf(slot), end = html.lastIndexOf("</body>");
      if (position >= 0 && end > position) {
        shell = { before: html.slice(0, position), after: html.slice(position + slot.length, end), close: html.slice(end) };
        emptyShells.set(key, shell);
      }
    }
    if (shell) {
      const fragmentContext: EntryContext = { ...context, renderMeta: { didRenderScripts: true },
        routeModules: { ...context.routeModules, root: { ...context.routeModules.root, default: Outlet,
          Layout: ({ children }: { children: ReactNode }) => <UiLocaleContext.Provider value={locale}>{children}<LibrarySlot /></UiLocaleContext.Provider> } } };
      const fragment = await renderToReadableStream(<ServerRouter context={fragmentContext} url={request.url} />,
        { signal: request.signal, onError(error) { console.error("Empty library rendering failed", error); status = 500; } });
      const html = await new Response(fragment).text();
      const position = html.indexOf(slot);
      if (position < 0) throw new Error("Missing empty library outlet");
      headers.append("Server-Timing", `library-shell;desc=${cached ? "HIT" : "MISS"}`);
      return new Response(shell.before + html.slice(0, position) + shell.after + html.slice(position + slot.length) + shell.close,
        { status, headers });
    }
  }
  const body = await renderToReadableStream(
    <ServerRouter context={context} url={request.url} />,
    {
      signal: request.signal,
      onError(error) {
        console.error("SSR rendering failed", error);
        status = 500;
      },
    },
  );
  await body.allReady;
  return new Response(body, { status, headers });
}
