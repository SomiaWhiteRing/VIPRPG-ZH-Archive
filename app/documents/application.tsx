import { savedIndex, rememberIndex, type PublicIndex } from "@/app/characters/index-client";
import { requestPageData } from "@/lib/ui/api-response";
import type { ComponentType } from "react";
import {
  createBrowserRouter, createMemoryRouter, matchRoutes, redirect, RouterProvider,
  type ClientLoaderFunction, type DataStrategyFunction, type LinksFunction, type MetaFunction,
  type RouteObject, type ShouldRevalidateFunction,
} from "react-router";
import pages, { type PageRoute } from "../routes";
import type { loader } from "../root.server";
import { pageMetaDescriptors } from "@/lib/ui/page-metadata";
import { parseUiLocale, type UiLocale } from "@/lib/i18n/locale";
import { prepareUiLocale } from "@/lib/i18n/dictionaries";

export type PageState = {
  path: string;
  failure: { id: string; status: number; data: unknown } | null;
  locale: UiLocale;
  loaderData: Record<string, unknown> & { root?: Awaited<ReturnType<typeof loader>> };
  actionData: Record<string, unknown> | null;
};

type View = {
  default: ComponentType;
  ErrorBoundary?: ComponentType;
  meta?: MetaFunction;
  links?: LinksFunction;
  handle?: object;
  shouldRevalidate?: ShouldRevalidateFunction;
  clientLoader?: ClientLoaderFunction;
};
const views = import.meta.glob<View>("/app/**/{root,not-found,page,layout,days,detail}.tsx");
const modules = new Map<string, View>();
async function loadView(id: string) {
  const view = await views[`/app/${id}.tsx`]();
  modules.set(id, view);
  return { Component: view.default, ErrorBoundary: view.ErrorBoundary,
    handle: view.handle, shouldRevalidate: view.shouldRevalidate };
}

// A navigation shares a single request for the matched server loaders. Catalog
// views can answer locally and ask for their own loader only on a cache miss.
const navigate: DataStrategyFunction = async ({ request, matches, params, context, url, pattern }) => {
  const explicit = parseUiLocale(url.searchParams.get("lang"));
  if (explicit) await prepareUiLocale(explicit);
  const pending = matches.filter(match => match.shouldCallHandler());
  const method = request.method;
  const ids = pending.map(match => match.route.id);
  let response: Promise<Record<string, unknown>> | undefined;
  async function fetchData(routes: string[]) {
    const target = new URL(request.url);
    target.pathname = target.pathname === "/" ? "/_root.data" : target.pathname.replace(/\/$/, "") + ".data";
    target.searchParams.set("_routes", routes.join(","));
    const next = new Request(target, request);
    const index = target.pathname === "/characters.data" && routes.includes("characters/page")
      ? savedIndex() : null;
    if (index?.stamp && index.data) next.headers.set("X-Character-Index", index.stamp);
    const data = await requestPageData<PageState & { redirect?: string }>(next);
    if (data.redirect) throw redirect(data.redirect);
    if (data.loaderData?.root) await prepareUiLocale(data.loaderData.root.uiLocale);
    const characters = data.loaderData?.["characters/page"] as PublicIndex | undefined;
    if (characters) {
      if (index && !characters.data && index.stamp === characters.stamp) characters.data = index.data;
      else rememberIndex(characters);
    }
    return method === "GET" ? data.loaderData : data.actionData ?? {};
  }
  const resolved = await Promise.all(pending.map(async match => {
    const id = match.route.id;
    const result = await match.resolve(async () => {
      const client = modules.get(id)?.clientLoader;
      if (client && method === "GET") {
        return client({ request, params, context, url, pattern,
          serverLoader: async () => (await fetchData([id]))[id] as never });
      }
      response ??= fetchData(ids.filter(key => !modules.get(key)?.clientLoader));
      return (await response)[id] ?? null;
    });
    return [id, result] as const;
  }));
  return Object.fromEntries(resolved);
};

function metadata(state: ReturnType<typeof createBrowserRouter>["state"], locale: UiLocale) {
  const { matches, location, loaderData, errors } = state;
  const error = errors && Object.values(errors)[0];
  const descriptors = matches.map(match => ({
    id: match.route.id, params: match.params, pathname: match.pathname, loaderData: loaderData[match.route.id],
    handle: match.route.handle, meta: [],
  }));
  const leaf = [...descriptors].reverse().find(match => modules.get(match.id)?.meta);
  const meta = leaf && modules.get(leaf.id)?.meta;
  if (!meta || error) return pageMetaDescriptors({}, error, locale);
  return meta({ ...leaf, location, matches: descriptors, error } as Parameters<MetaFunction>[0]) ?? [];
}

export async function application(state: PageState) {
  const path = import.meta.env.SSR ? state.path : location.pathname + location.search + location.hash;
  const matches = matchRoutes(pages as RouteObject[], path)!;
  const initial = new Map(await Promise.all(matches.map(async ({ route }) =>
    [route.id!, await loadView(route.id!)] as const)));
  function route({ id, children, ...path }: PageRoute): RouteObject {
    const view = initial.get(id);
    return { id, ...path, children: children?.map(route),
      ...(view ?? { lazy: () => loadView(id) }),
      // Data requests are batched by the navigation strategy.
      loader: true, action: true,
    } as RouteObject;
  }
  const routes = pages.map(route);
  const { failure } = state;
  const boundary = failure && modules.get(failure.id)?.ErrorBoundary ? failure.id : "root";
  const hydrationData = {
    loaderData: state.loaderData, actionData: state.actionData,
    errors: failure ? { [boundary]: { status: failure.status, statusText: "", internal: false, data: failure.data } } : null,
  };
  const router = import.meta.env.SSR
    ? createMemoryRouter(routes, { initialEntries: [path], hydrationData })
    : createBrowserRouter(routes, { hydrationData, dataStrategy: navigate });
  const tags = metadata(router.state, state.locale);
  const links = matches.flatMap(({ route }) => modules.get(route.id!)?.links?.() ?? []);
  if (!import.meta.env.SSR) {
    router.subscribe(next => {
      if (next.navigation.state !== "idle") return;
      const tags = metadata(next, state.locale);
      for (const tag of tags) {
        if ("title" in tag) document.title = String(tag.title);
        if ("name" in tag && tag.name === "description")
          document.querySelector('meta[name="description"]')?.setAttribute("content", String(tag.content));
      }
      const canonical = tags.find(tag => "href" in tag);
      const existing = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
      if (canonical && "href" in canonical) {
        const link = existing ?? document.createElement("link");
        link.rel = "canonical";
        link.href = String(canonical.href);
        if (!existing) document.head.appendChild(link);
      } else existing?.remove();
      const robots = tags.find(tag => "name" in tag && tag.name === "robots");
      const current = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
      if (robots && "content" in robots) {
        const meta = current ?? document.createElement("meta");
        meta.name = "robots";
        meta.content = String(robots.content);
        if (!current) document.head.appendChild(meta);
      } else current?.remove();
    });
  }
  return { element: <RouterProvider router={router} />, tags, links };
}
