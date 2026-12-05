import { renderToReadableStream } from "react-dom/server";
import { ServerRouter, type EntryContext, type RouterContextProvider } from "react-router";
import type { GameLibrarySummary } from "@/lib/dto/db/game-library";
import { DocumentFragmentContext, PublicCardSlots } from "./components/document-fragment";
import { parseUiLocale } from "@/lib/i18n/locale";
import { readDocumentShell, storeDocumentShell } from "./.server/storage/document-shell";
import { runtimeContext } from "./.server/router-context";
import type { loader as rootLoader } from "./root";

const cardMarkup = new Map<string, { signature: string; html: string }>();


export default async function handleRequest(request: Request, status: number, headers: Headers, context: EntryContext,
  loadContext: RouterContextProvider) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  if (request.method === "HEAD") return new Response(null, { status, headers });

  const url = new URL(request.url);
  const data = context.staticHandlerContext.loaderData;
  const root = data.root as Awaited<ReturnType<typeof rootLoader>> | undefined;
  const matches = context.staticHandlerContext.matches;
  const leaf = matches.at(-1)?.route.id;
  const profileSection = /^\/users\/[1-9]\d*\/(?:timeline|comments|history|favorites)$/.test(url.pathname);
  const form = ["/login", "/register", "/forgot-password"].includes(url.pathname) &&
    [...url.searchParams.keys()].every(name => name === "next" || name === "lang");
  const useShell = form || profileSection || ["/games", "/tags", "/sea"].includes(url.pathname);
  const onError = (error: unknown) => { console.error("SSR rendering failed", error); status = 500; };
  if (import.meta.env.PROD && useShell && status === 200 && request.method === "GET" && leaf &&
      root && !root.session && !root.embedded && !request.headers.has("Cookie") && !request.headers.has("Authorization")) {
    const runtime = loadContext.get(runtimeContext);
    const key = `public-shell/v1/${leaf}/${root.uiLocale}/${parseUiLocale(url.searchParams.get("lang")) ?? "auto"}.json`;
    const shared = await readDocumentShell(runtime, key);
    let shell = shared.shell;
    const slots = new Map<number, string | null>();
    const writes = new Map<number, { key: string; signature: string }>();
    const library = url.pathname === "/games" ? data[leaf] : url.pathname === "/tags" ? data[leaf]?.data : undefined;
    for (const card of (library?.works ?? []) as GameLibrarySummary[]) {
      const cardKey = `${root.uiLocale}/${parseUiLocale(url.searchParams.get("lang")) ?? "auto"}/${card.id}`;
      const signature = JSON.stringify(card);
      const saved = cardMarkup.get(cardKey);
      slots.set(card.id, saved?.signature === signature ? saved.html : null);
      if (saved?.signature !== signature) writes.set(card.id, { key: cardKey, signature });
    }
    const fragment = await renderToReadableStream(<DocumentFragmentContext.Provider value={shell ? "fragment" : "capture"}><PublicCardSlots.Provider value={slots}>
      <ServerRouter context={context} url={request.url} />
    </PublicCardSlots.Provider></DocumentFragmentContext.Provider>, { signal: request.signal, onError });
    await fragment.allReady;
    const html = await new Response(fragment).text();
    const before = '<template data-doc-part="before"></template>', after = '<template data-doc-part="after"></template>';
    const handoff = '<template data-doc-part="handoff"></template>';
    const h = html.indexOf("</head>"), a = html.indexOf(before), b = html.indexOf(after), c = html.indexOf(handoff);
    if (h < 0 || a < h || b < a || c < b) throw new Error("Missing public document fragments");
    if (!shell) {
      // The cold request renders once. Store only the bytes outside the authorized outlet;
      // the current head, bootstrap scripts and hydration payload always come from this request.
      shell = { before: html.slice(h + 7, a), after: html.slice(b + after.length, c) };
      if (status === 200) storeDocumentShell(runtime, key, shell);
    }
    let content = html.slice(a + before.length, b);
    if (writes.size) {
      content = content.replace(/<template data-card-start="(\d+)"><\/template>([\s\S]*?)<template data-card-end="\1"><\/template>/g,
        (_, id: string, markup: string) => {
          const entry = writes.get(Number(id));
          if (entry && status === 200) {
            cardMarkup.set(entry.key, { signature: entry.signature, html: markup });
            if (cardMarkup.size > 2048) cardMarkup.delete(cardMarkup.keys().next().value!);
          }
          return markup;
        });
    }
    headers.append("Server-Timing", `public-shell;desc=${shared.source}`);
    if (slots.size) headers.append("Server-Timing", `public-cards;desc="${slots.size - writes.size}/${slots.size}"`);
    if (url.pathname === "/games" && library?.publicEmpty)
      headers.append("Server-Timing", `library-shell;desc=${shared.source === "MISS" ? "MISS" : "HIT"}`);
    return new Response(html.slice(0, h + 7) + shell.before + content +
      shell.after + html.slice(c + handoff.length), { status, headers });
  }
  const body = await renderToReadableStream(<ServerRouter context={context} url={request.url} />,
    { signal: request.signal, onError });
  await body.allReady;
  return new Response(body, { status, headers });
}
