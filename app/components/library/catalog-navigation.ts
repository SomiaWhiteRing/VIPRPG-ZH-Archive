import { useEffect } from "react";
import { useRevalidator } from "react-router";
import { libraryQuery } from "@/lib/library-query";
import { catalogMatches, catalogPage, catalogUsesCounts, type CatalogCounts, type PublicCatalog } from "@/lib/public-catalog";
import { readJsonResponse, requestJsonValue, requestResponse } from "@/lib/ui/api-response";

let cached: PublicCatalog | undefined;

export async function readNavigationCatalog(request: Request, route: "games" | "tags" | "characters" | "creators") {
  const previous = cached;
  const headers = new Headers({ "X-Library-Route": route });
  if (previous) headers.set("If-None-Match", `W/"${previous.revision}"`);
  const response = await requestResponse("/api/catalog", { cache: "no-store", headers, signal: request.signal });
  // Disabled routes continue through the server loader.
  if (response.status === 204) return null;
  const publicData = response.status === 304 && previous ? previous : await readJsonResponse<PublicCatalog>(response);
  cached = publicData;
  let catalog = publicData;
  let memberCounts: CatalogCounts = {};
  if (response.headers.get("X-Catalog-Member") === "1") {
    const privateResponse = await requestResponse("/api/catalog/member", { cache: "no-store", signal: request.signal });
    if (privateResponse.status === 401) return null;
    const delta = await readJsonResponse<{ catalog: PublicCatalog; titleIds: number[]; counts: CatalogCounts }>(privateResponse);
    // If a concurrent edit straddled the two reads, resolve this navigation with
    // the private route loader. Never pair public and member fields across revisions.
    if (delta.catalog.revision !== publicData.revision) return null;
    memberCounts = delta.counts;
    if (delta.catalog.works.length) {
      const order = new Map(delta.titleIds.map((id, index) => [id, index]));
      const works = [...publicData.works, ...delta.catalog.works.filter(work => memberCounts[work.card.id])]
        .map(work => ({ ...work, titleOrder: order.get(work.card.id)! })).sort((a, b) => b.card.id - a.card.id);
      catalog = { revision: publicData.revision, works, genres: { ...publicData.genres, ...delta.catalog.genres },
        characters: { ...publicData.characters, ...delta.catalog.characters },
        characterOriginalNames: { ...publicData.characterOriginalNames, ...delta.catalog.characterOriginalNames },
        uploaders: { ...publicData.uploaders, ...delta.catalog.uploaders } };
    }
  }
  return { catalog, memberCounts, member: response.headers.get("X-Catalog-Member") === "1" };
}

export async function loadCatalogNavigation(request: Request, route: "games" | "tags") {
  const result = await readNavigationCatalog(request, route);
  if (!result) return null;
  const { catalog, memberCounts } = result;
  const params = new URL(request.url).searchParams;
  const query = libraryQuery(Object.fromEntries([...new Set(params.keys())].map(name => [name, params.get(name)!])));
  const matches = catalogMatches(catalog, query);
  const ranked = catalogUsesCounts(query.sort);
  const counts = ranked && matches.length ? { ...await requestJsonValue<CatalogCounts>("/api/catalog/counts", { signal: request.signal }), ...memberCounts } : memberCounts;
  const data = catalogPage(catalog, ranked ? matches.filter(work => counts[work.card.id]) : matches, query, counts);
  const fillCountIds = ranked ? [] : data.works.map(work => work.id).filter(id => !memberCounts[id]);
  return { data, fillCountIds };
}

// Canonical documents already contain their page. Only the empty document needs
// an initial load. A restored tab checks the same authoritative version again.
export function useCatalogRevalidation(shell: boolean, enabled: boolean) {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    if (shell) void revalidate();
    if (!enabled) return;
    const visible = () => { if (document.visibilityState === "visible") void revalidate(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) void revalidate(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", restored);
    };
  }, [shell, enabled, revalidate]);
}
