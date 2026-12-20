import { namePair } from "@/lib/i18n/content-names";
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
import { SEARCH_SCOPES, searchScopeLabel } from "@/lib/search";
import { SectionNavigation } from "@/app/components/ui/section-navigation";
import { Search } from "lucide-react";
import type { MetaFunction } from "react-router";
import { Form, useLoaderData } from "react-router";
import type { loader } from "./page.server";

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
  return <SearchView {...useLoaderData<typeof loader>()} />;
}

export function SearchView({ counts, discussions, query, scope, page, result, directory }: Awaited<ReturnType<typeof loader>>) {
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
              {directory.items.map((character) => {
                const { primary, secondary } = namePair(uiLocale, character.primaryName, character.originalName);
                return <CharacterCard
                  character={character}
                  displayName={primary}
                  secondaryName={secondary}
                  headingLevel={2}
                  key={character.id}
                />;
              })}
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
