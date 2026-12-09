import { readNavigationCatalog } from "../library/catalog-navigation";
import { readJsonResponse, requestResponse } from "@/lib/ui/api-response";
import { parseWorkCreditSort } from "@/lib/params";
import { creditFilterKeys, readCreditFilters, type CreditFacets, type CreditSubject, type CreditMatch } from "@/lib/work-credit-filters";
import type { CreditCatalog } from "@/app/.server/db/credit-catalog";
import type { CharacterWork } from "@/lib/dto/db/character-detail";
import type { CreatorWorkCredit } from "@/lib/dto/db/creator-library";

let cached: { key: string; etag: string; scope: CreditCatalog } | undefined;

export async function loadCreditNavigation(request: Request, subject: CreditSubject, id: string) {
  const result = await readNavigationCatalog(request, subject === "character" ? "characters" : "creators");
  if (!result) return null;
  const params = new URL(request.url).searchParams;
  const filters = readCreditFilters(params, subject);
  const sort = parseWorkCreditSort(params.get("sort"));
  const key = `/api/catalog/credits/${subject}/${encodeURIComponent(id)}`;
  const previous = cached?.key === key ? cached : undefined;
  const response = await requestResponse(key + "?" + new URLSearchParams(filters), { signal: request.signal,
    cache: "no-store", headers: previous ? { "If-None-Match": previous.etag } : {} });
  if (response.status === 409) return null;
  if (response.status === 404) throw new Response(null, { status: 404 });
  const scope = response.status === 304 && previous ? previous.scope : await readJsonResponse<CreditCatalog>(response);
  if (scope.revision !== result.catalog.revision || scope.member !== result.member) return null;
  cached = { key, etag: response.headers.get("ETag")!, scope };

  const cards = new Map(result.catalog.works.map(work => [work.card.id, work.card]));
  const keys = creditFilterKeys[subject];
  const selected = new Map(keys.filter(key => filters[key]).map(key => {
    const options = scope.membership[key];
    return [key, new Set(options && Object.hasOwn(options, filters[key]!) ? options[filters[key]!] : [])] as const;
  }));
  const matches = (workId: number, except?: string) => keys.every(key => key === except || !selected.has(key) || selected.get(key)!.has(workId));
  const facets: CreditFacets = { ...scope.facets };
  if (!scope.mixed) for (const key of keys) {
    facets[key] = (facets[key] ?? []).map(option => ({ ...option,
      count: scope.membership[key][option.value].filter(workId => matches(workId, key)).length,
    })).filter(option => option.count || option.value === filters[key]).sort((a, b) => b.count - a.count);
  }
  const ordered = scope.orders.filter(row => scope.mixed || (row.id !== null && matches(row.id)));
  if (sort === "release") ordered.sort((a, b) => a.releaseOrder - b.releaseOrder);
  const total = ordered.length, pageSize = 20;
  const requested = Number(params.get("page") || "1");
  const page = Number.isFinite(requested) ? Math.max(1, Math.min(Math.ceil(total / pageSize), Math.floor(requested))) : 1;
  const visible = ordered.slice((page - 1) * pageSize, page * pageSize).flatMap(row => row.id !== null && cards.has(row.id) ? [cards.get(row.id)!] : []);
  const base = { sort, filters, facets, total, page, pageSize, locale: undefined };
  if ("primaryName" in scope.entity) {
    const items: CharacterWork[] = visible.flatMap(card => {
      const credits = scope.roles.filter(row => row.workId === card.id).map(row => ({ ...row, id: card.id,
        audience: result.memberCounts[card.id] ? "members" as const : "public" as const, title: card.chineseTitle ?? card.originalTitle, originalTitle: card.originalTitle,
        authorName: card.creators.map(c => c.displayName.trim()).filter(Boolean).join("、"), releaseDate: card.originalReleaseDate,
        engineFamily: card.engineFamily, language: card.language, coverBlobSha256: card.coverBlobSha256 }));
      return credits.length ? [{ ...credits[0], credits }] : [];
    });
    return { ...base, kind: "character" as const, character: scope.entity, items };
  }
  const matchingStaff: Record<number, CreditMatch[]> = {};
  const creator = scope.entity;
  const items = visible.flatMap(card => {
    const staff = scope.staff.filter(row => row.workId === card.id);
    const credits: CreatorWorkCredit[] = staff.filter(row => row.creator === creator.id).map(row => ({ ...row,
      audience: result.memberCounts[card.id] ? "members" : "public", workTitle: card.chineseTitle ?? card.originalTitle, workOriginalTitle: card.originalTitle,
      authorName: card.creators.map(c => c.displayName.trim()).filter(Boolean).join("、"), originalReleaseDate: card.originalReleaseDate,
      engineFamily: card.engineFamily, language: card.language, coverBlobSha256: card.coverBlobSha256, status: "published" }));
    if (filters.creator) matchingStaff[card.id] = staff.filter(row => String(row.creator) === filters.creator)
      .map(row => ({ name: row.displayName, job: row.job }));
    return credits.length ? [{ ...credits[0], credits }] : [];
  });
  return { ...base, kind: "creator" as const, creator, items, matchingStaff };
}
