import { preferredName } from "@/lib/i18n/content-names";
import { useId, useState, type ReactNode } from "react";
import { ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { BackLink } from "@/app/components/ui/back-link";
import { Button } from "@/app/components/ui/button";
import { EmptyState } from "@/app/components/ui/empty-state";
import { Input } from "@/app/components/ui/input";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { PageContainer } from "@/app/components/ui/page-container";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { useVisibleWorkItems } from "@/app/components/work/use-visible-work-items";
import { formatNumber } from "@/lib/format";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import type { WorkCreditSort } from "@/lib/params";
import { cn } from "@/lib/ui/cn";
import type { WorkAudience } from "@/lib/work-visibility";
import {
  creditFilterKeys,
  creditJobLabel,
  type CreditFacets,
  type CreditFilterKey,
  type CreditFilters,
  type CreditOption,
  type CreditSubject,
} from "@/lib/work-credit-filters";

export function CreditWorkBrowser({
  subject,
  id,
  name,
  portrait,
  items,
  overall,
  total,
  facets,
  filters,
  sort,
  page,
  pageSize,
  children,
}: {
  subject: CreditSubject;
  id: number;
  name: string;
  portrait: ReactNode;
  items: { audience: WorkAudience }[];
  children: ReactNode;
  overall: number;
  total: number;
  facets: CreditFacets;
  filters: CreditFilters;
  page: number;
  pageSize: number;
  sort: WorkCreditSort;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const [expanded, setExpanded] = useState(false);
  const visibleItems = useVisibleWorkItems(items);
  const isCharacter = subject === "character";
  const detailPath = `/${isCharacter ? "characters" : "creators"}/${id}`;
  const basePath = detailPath + "/works";
  const params = { ...filters, ...(sort === "release" ? { sort } : {}) };
  const groups = creditFilterKeys[subject];
  const active = groups.filter(key => filters[key]);
  const hasOptions = groups.some(key => facets[key]?.length);
  const titles = {
    job: t("creditBrowse.ownJob"),
    character: t("creditBrowse.characters"),
    creator: t(isCharacter ? "creditBrowse.appearanceAuthors" : "creditBrowse.collaborators"),
  };
  function label(key: CreditFilterKey, value: string, option?: CreditOption) {
    if (key === "job") return creditJobLabel(value, locale);
    return option ? preferredName(locale, option.label, option.originalName ?? null) : value;
  }
  function href(key: CreditFilterKey | "sort", value?: string) {
    const query = new URLSearchParams(params);
    if (value) query.set(key, value);
    else query.delete(key);
    return basePath + (query.size ? "?" + query : "");
  }
  return (
    <PageContainer className="max-w-[1180px]">
      <BackLink href={detailPath + "#sec-works"} label={t(isCharacter ? "character.back" : "creator.back")} variant="text" />
      <header className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border pb-5">
        {portrait}
        <h1 className="min-w-0 flex-1 font-serif text-2xl font-bold leading-tight sm:text-3xl">
          {t(isCharacter ? "creditBrowse.appearances" : "creditBrowse.credits", { name })}
        </h1>
        <span className="text-sm tabular-nums text-muted">
          {active.length ? t("creditBrowse.count", { matched: total, total: overall }) : t("favorite.workCount", { count: overall })}
        </span>
      </header>
      <div className={hasOptions ? "grid items-start gap-x-9 lg:grid-cols-[minmax(0,1fr)_17rem]" : ""}>
        {hasOptions && (
          <aside aria-label={t("creditBrowse.filters")} className="border-b border-border lg:col-start-2 lg:row-start-1 lg:border-b-0 lg:border-l lg:pl-6 lg:pt-2">
            <Button aria-controls="credit-filter-options" aria-expanded={expanded} className="my-2 lg:hidden" onClick={() => setExpanded(!expanded)} size="sm" type="button" variant="neutral">
              <SlidersHorizontal aria-hidden />
              {t("creditBrowse.filters")}
              <ChevronDown aria-hidden className={cn("transition-transform", expanded && "rotate-180")} />
            </Button>
            <div id="credit-filter-options" className={expanded ? "block" : "hidden lg:block"}>
              {groups.map(key => {
                const options = facets[key] ?? [];
                if (!options.length) return null;
                return (
                  <FilterGroup
                    key={key}
                    title={titles[key]}
                    options={options}
                    selected={filters[key]}
                    label={option => label(key, option.value, option)}
                    href={value => href(key, value)}
                  />
                );
              })}
            </div>
          </aside>
        )}
        <section className="min-w-0 lg:col-start-1 lg:row-start-1">
          <nav aria-label={t("library.sortLabel")} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-2.5 text-sm font-semibold text-muted">
            <span className="text-[13px]">{t("library.sort")}</span>
            {(["upload", "release"] as const).map(value => (
              <Link
                key={value}
                rel={value === "upload" && !active.length ? undefined : "nofollow"}
                to={href("sort", value === "release" ? value : undefined)}
                aria-current={sort === value ? "true" : undefined}
                className="min-h-8 py-1.5 hover:text-foreground aria-[current=true]:text-primary"
              >
                {t(value === "upload" ? "library.uploadDate" : "library.release")}
              </Link>
            ))}
          </nav>
          {active.length > 0 && (
            <div aria-label={t("library.active")} className="flex flex-wrap items-center gap-2 border-b border-border py-2.5 text-sm">
              <span className="font-bold text-muted">{t("library.active")}</span>
              {active.map(key => {
                const value = filters[key]!;
                const display = label(key, value, facets[key]?.find(option => option.value === value));
                return (
                  <Link
                    key={key}
                    rel="nofollow"
                    aria-label={t("creditBrowse.remove", { group: titles[key], value: display })}
                    className="inline-flex min-h-8 items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2.5 text-xs font-bold text-primary hover:border-primary"
                    to={href(key)}
                  >
                    {display}
                    <X aria-hidden size={14} />
                  </Link>
                );
              })}
              <Link
                rel={sort === "release" ? "nofollow" : undefined}
                className="px-1 font-bold text-accent hover:underline"
                to={basePath + (sort === "release" ? "?sort=release" : "")}
              >
                {t("library.clear")}
              </Link>
            </div>
          )}
          {total && visibleItems.length ? children : <EmptyState title={t(active.length ? "search.emptyWorks" : isCharacter ? "character.emptyWorks" : "creator.emptyCredits")} />}
          <PaginationLinks basePath={basePath} params={params} page={page} pageSize={pageSize} total={total} />
        </section>
      </div>
    </PageContainer>
  );
}

function FilterGroup({ title, options, selected, label, href }: {
  title: string; options: CreditOption[]; selected?: string; label: (option: CreditOption) => string;
  href: (value?: string) => string;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const headingId = useId();
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const searchable = options.length > 8;
  const term = searchable ? query.trim().toLowerCase() : "";
  const matches = term ? options.filter(option => (label(option) + " " + option.label + " " + option.aliases).toLowerCase().includes(term)) : options;
  let visible = searchable && !showAll && !term ? matches.slice(0, 8) : matches;
  if (searchable && !showAll && !term && selected && !visible.some(option => option.value === selected)) {
    const picked = matches.find(option => option.value === selected);
    if (picked) visible = [...visible, picked];
  }
  return (
    <section aria-labelledby={headingId} className="border-b border-border py-3 last:border-b-0">
      <div className="mb-2 rounded-md bg-card px-3 py-1.5">
        <h2 id={headingId} className="m-0 min-w-0 wrap-anywhere font-display text-base font-normal">{title}</h2>
      </div>
      {searchable && (
        <Input
          className="mb-2 h-8"
          type="search"
          aria-label={t("creditBrowse.find", { group: title })}
          placeholder={t("creditBrowse.find", { group: title })}
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      )}
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {visible.map(option => {
          const isSelected = option.value === selected;
          return (
            <li key={option.value}>
              <Link
                prefetch="none"
                rel="nofollow"
                to={href(isSelected ? undefined : option.value)}
                aria-current={isSelected ? "true" : undefined}
                className="flex min-h-8 items-baseline justify-between gap-3 rounded-md px-2.5 py-1.5 text-sm hover:bg-muted/10 aria-[current=true]:bg-primary/10 aria-[current=true]:font-semibold aria-[current=true]:text-primary pointer-coarse:min-h-11"
              >
                <span className="min-w-0 wrap-anywhere">{label(option)}</span>
                <span className="shrink-0 font-mono text-xs tabular-nums text-muted">{formatNumber(option.count, locale)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {searchable && !term && (
        <Button type="button" variant="ghost" size="sm" className="mt-1" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? t("creditBrowse.less") : t("creditBrowse.more", { count: options.length })}
        </Button>
      )}
    </section>
  );
}
