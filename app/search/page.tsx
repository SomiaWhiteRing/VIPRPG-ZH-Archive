import { searchCatalogs } from "@/app/.server/db/catalogs";
import { readCharacterCounts } from "@/app/.server/db/character-index";
import { listPublicCreators } from "@/app/.server/db/creator-library";
import { searchScopeCounts } from "@/app/.server/db/search-counts";
import { searchGameWorks } from "@/app/.server/db/game-library";
import { searchPublicCharacters } from "@/app/.server/db/taxonomy-library";
import { listCombinedTags } from "@/app/.server/db/user-work-tags";
import { loadDiscussionSearch } from "@/app/.server/forum/search-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { AppRuntime } from "@/app/.server/runtime";
import { CatalogListRow } from "@/app/catalogs/catalog-list-row";
import { CharacterCard } from "@/app/components/characters/character-card";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { TagCloud } from "@/app/components/library/tag-cloud";
import { SearchResultRow } from "@/app/components/search/search-result-row";
import { CreatorCard } from "@/app/creators/creator-card";
import { EmptyState } from "@/app/components/ui/empty-state";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import { PageContainer } from "@/app/components/ui/page-container";
import { Rm2kButton } from "@/app/components/ui/rm2k-button";
import { DiscussionSearchResults } from "@/app/discussions/search/results";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { translate } from "@/lib/i18n/core";
import { UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { useMessages, useNavigationLocale, useUiLocale } from "@/lib/i18n/react";
import { FORUM_SEARCH_QUERY_LENGTH } from "@/lib/forum-search-index";
import { stringParam } from "@/lib/params";
import { getSearchScope, SEARCH_SCOPES, searchScopeLabel, type SearchScope } from "@/lib/search";
import { SectionNavigation } from "@/app/components/ui/section-navigation";
import { Search } from "lucide-react";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, useLoaderData } from "react-router";

const DIRECTORY_PAGE_SIZE = 20;

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const params = await searchParams;
  const query = stringParam(params.q).trim();
  const [scope] = getSearchScope(stringParam(params.scope));
  const requestedPage = Number.parseInt(stringParam(params.page), 10);
  const page = Number.isSafeInteger(requestedPage * DIRECTORY_PAGE_SIZE) && requestedPage > 0 ? requestedPage : 1;
  const [counts, result, directory, discussions] = await Promise.all([
    searchScopeCounts(runtime, query, scope),
    query && scope === "works" ? searchGameWorks(runtime, { query, page }) : null,
    query && scope !== "works" && scope !== "discussions"
      ? listDirectory(runtime, scope, query, page)
      : null,
    scope === "discussions" ? loadDiscussionSearch(runtime, { params }) : null,
  ]);
  if (query && discussions && !discussions.error) counts.discussions = discussions.result.total;
  return {
    counts,
    discussions,
    query,
    scope,
    page: result?.page ?? page,
    locale: runtime.uiLocale,
    result,
    directory,
  };
}

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors(
    {
      title: loaderData?.query
        ? [translate(locale, "search.titleQuery", { query: loaderData.query }), searchScopeLabel(loaderData.scope, locale)]
        : translate(locale, "search.title"),
      page:
        loaderData?.discussions?.result.page ?? (loaderData?.query ? loaderData.page : undefined),
    },
    error, locale,
  );
};

export default function SearchPage() {
  const { counts, discussions, query, scope, page, result, directory } =
    useLoaderData<typeof loader>();
  const t = useMessages();
  const locale = useNavigationLocale();
  const uiLocale = useUiLocale();
  const scopeLabel = searchScopeLabel(scope, uiLocale);
  const resultsLabel = t("search.resultsScope", { scope: scopeLabel });
  const total = counts[scope];
  return (
    <PageContainer className="max-w-5xl">
      <header>
        <Form
          key={`${scope}:${query}`}
          className="flex min-w-0 gap-2"
          action="/search"
          role="search"
          aria-label={t("search.heading")}
        >
          <Label className="sr-only" htmlFor="search-query">
            {t("search.keyword")}
          </Label>
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              className="h-11 pl-10 text-base shadow-none"
              id="search-query"
              name="q"
              defaultValue={query}
              placeholder={t("search.placeholder")}
              type="search"
              maxLength={scope === "discussions" ? FORUM_SEARCH_QUERY_LENGTH : undefined}
            />
          </div>
          <input name="scope" type="hidden" value={scope} />
          {locale && <input name={UI_LOCALE_PARAM} type="hidden" value={locale} />}
          <Rm2kButton className="px-5" type="submit">{t("search.submit")}</Rm2kButton>
        </Form>
      </header>
      <SectionNavigation
        ariaLabel={t("search.scope")}
        className="mb-5"
        wrap
        items={SEARCH_SCOPES.map(([value]) => {
          const params = new URLSearchParams({ scope: value });
          if (query) params.set("q", query);
          if (locale) params.set(UI_LOCALE_PARAM, locale);
          return {
            href: `/search?${params}`,
            label: searchScopeLabel(value, uiLocale),
            active: scope === value,
            count: counts[value],
          };
        })}
      />
      <p className="sr-only" role="status">
        {total !== undefined && (scope === "discussions"
          ? t("forum.searchCount", { count: total })
          : t("search.count", { query, scope: scopeLabel, count: total }))}
      </p>
      {scope === "discussions" ? (
        discussions && <DiscussionSearchResults {...discussions} />
      ) : !query ? null : result ? (
        <>
          {result.items.length > 0 ? (
            <section className="divide-y divide-border" aria-label={resultsLabel}>
              {result.items.map((work) => (
                <SearchResultRow key={work.id} work={work} query={query} />
              ))}
            </section>
          ) : (
            <EmptyState title={t("search.emptyWorks")} />
          )}
          <PaginationLinks
            basePath="/search"
            page={page}
            pageSize={result.pageSize}
            params={{ q: query, scope }}
            total={total ?? 0}
          />
        </>
      ) : (
        <>
          {!directory?.items.length ? (
            <EmptyState title={t("search.emptyScope", { scope: scopeLabel })} />
          ) : directory.scope === "tags" ? (
            <TagCloud tags={directory.items} label={resultsLabel} />
          ) : directory.scope === "characters" ? (
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={resultsLabel}>
              {directory.items.map((character) => (
                <CharacterCard
                  character={character}
                  displayName={character.primaryName}
                  originalName={character.originalName}
                  headingLevel={2}
                  key={character.id}
                />
              ))}
            </section>
          ) : directory.scope === "creators" ? (
            <section className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-4" aria-label={resultsLabel}>
              {directory.items.map((creator) => <CreatorCard creator={creator} key={creator.id} />)}
            </section>
          ) : (
            <section className="divide-y divide-border border-y border-border" aria-label={resultsLabel}>
              {directory.items.map((catalog) => <CatalogListRow catalog={catalog} key={catalog.id} />)}
            </section>
          )}
          {directory ? (
            <PaginationLinks
              basePath="/search"
              page={page}
              pageSize={directory.pageSize}
              params={{ q: query, scope }}
              total={total ?? 0}
            />
          ) : null}
        </>
      )}
    </PageContainer>
  );
}

async function listDirectory(
  runtime: AppRuntime,
  scope: Exclude<SearchScope, "works" | "discussions">,
  query: string,
  page: number,
) {
  const pageSize = DIRECTORY_PAGE_SIZE;
  const input = { query, limit: pageSize, offset: (page - 1) * pageSize };
  if (scope === "tags") return { scope, pageSize, items: await listCombinedTags(runtime, input) };
  if (scope === "catalogs") return { scope, pageSize, items: await searchCatalogs(runtime, query, pageSize, input.offset) };
  if (scope === "creators") return { scope, pageSize, items: await listPublicCreators(runtime, input) };

  const characters = await searchPublicCharacters(runtime, input);
  const { commentCounts, materialCounts } = await readCharacterCounts(runtime, characters.map((item) => item.id));
  const items = characters.map((item) => ({
    id: item.id,
    primaryName: item.primaryName,
    originalName: item.originalName,
    portrait: item.defaultPortrait,
    description: item.description,
    workCount: item.workCount,
    commentCount: commentCounts.get(item.id) ?? 0,
    materialCount: materialCounts.get(item.id) ?? 0,
  }));
  return { scope, items, pageSize };
}
