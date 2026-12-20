import { characterName } from "@/lib/i18n/content-names";
import { RichMessage } from "@/app/components/ui/rich-message";
import type { loadGameLibrary } from "@/app/.server/game-library-page";
import { GameCard } from "@/app/components/home/game-card";
import { FavoriteTagSidebar } from "@/app/components/library/favorite-tag-sidebar";
import { FavoriteEntryDetails } from "@/app/components/library/favorite-entry-details";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { ReleasePeriodFilter } from "@/app/components/library/release-period-filter";
import { releasePeriodLabel } from "@/lib/release-period";
import { useLibraryViewPreference } from "@/app/components/library/view-preference";
import { Button } from "@/app/components/ui/button";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageHeader } from "@/app/components/ui/page-header";
import { GameLibraryListRow } from "@/app/games/game-library-list-row";
import type { GameLibrarySummary } from "@/lib/dto/db/game-library";
import { formatDate } from "@/lib/format";
import { engineLabel, LANGUAGE_OPTIONS, languageLabel } from "@/lib/labels";
import { referenceDurationLabel, WORK_REFERENCE_DURATIONS } from "@/lib/work-reference-duration";
import { LayoutGrid, List } from "lucide-react";
import type { CatalogCounts } from "@/lib/public-catalog";
import { requestJsonValue } from "@/lib/ui/api-response";
import { useEffect, useState, useId, type ReactNode } from "react";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { isFilteredGameList } from "@/lib/crawl-policy";

export type GameLibraryData = Awaited<ReturnType<typeof loadGameLibrary>>;

export function GameLibrary({
  data,
  basePath,
  title,
  emptyTitle,
  renderWorkActions,
  sidebar,
  showActiveFilters = true,
  fillCountIds,
}: {
  data: GameLibraryData;
  basePath: string;
  title?: string;
  emptyTitle?: string;
  renderWorkActions?: (work: GameLibrarySummary, isListView: boolean) => ReactNode;
  sidebar?: (releaseFilter: ReactNode) => ReactNode;
  showActiveFilters?: boolean;
  fillCountIds?: number[];
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const {
    referenceDuration,
    tag,
    language,
    original,
    sort,
    page,
    total,
    selectedTag,
    favoriteTags,
    activeParams,
    hasFilters,
  } = data;
  const [live, setLive] = useState<{ page: GameLibraryData; counts: CatalogCounts } | null>(null);
  useEffect(() => {
    if (!fillCountIds?.length) return;
    const controller = new AbortController();
    const ids = fillCountIds.join(",");
    void requestJsonValue<CatalogCounts>(`/api/catalog/counts?ids=${ids}`, { signal: controller.signal })
      .then(counts => setLive({ page: data, counts }))
      .catch(error => { if (!controller.signal.aborted) console.error("Library counts failed", error); });
    return () => controller.abort();
  }, [data, fillCountIds]);
  const works = live?.page === data ? data.works.filter(work => !fillCountIds?.includes(work.id) || live.counts[work.id])
    .map(work => ({ ...work, ...live.counts[work.id] })) : data.works;
  const [view, setView] = useLibraryViewPreference();
  const isListView = view === "list";
  const isFavoriteLibrary = data.userWorkKind === "favorite";
  const gamesHref = (params: Record<string, string | undefined>) => libraryHref(basePath, params);
  if (basePath.startsWith("/users/") && data.userWorkKind && total === 0 && !data.tag && !favoriteTags?.length) {
    return <EmptyState title={emptyTitle ?? t("search.emptyWorks")} />;
  }
  const WorkCard = isListView ? GameLibraryListRow : GameCard;
  const timeFilter = <ReleasePeriodFilter
    key={`${basePath}:${data.release}`}
    period={data.release}
    currentYear={data.currentYear}
    basePath={basePath}
    params={activeParams}
  />;
  const clearTimeFilter = <Link
    rel="nofollow"
    to={gamesHref({ ...activeParams, release: undefined, page: undefined })}
    aria-current={!data.release ? "true" : undefined}
    className="shrink-0 text-xs font-semibold text-primary hover:text-accent"
  >{t("library.all")}</Link>;
  const releaseFilter = <FilterSection label={t("library.release")} action={clearTimeFilter}>{timeFilter}</FilterSection>;
  return (
    <div className="@container/library">
      {title ? <PageHeader
        compact
        title={title}
        actions={
          <span className="text-sm text-muted">
            <RichMessage id="library.count" values={{ count: total }} components={{ emphasis: children => <strong key="count" className="tabular-nums text-foreground">{children}</strong> }} />
          </span>
        }
      /> : null}
      <div className={isFavoriteLibrary
        ? "flex flex-col gap-x-9 gap-y-5 pb-11 @min-[681px]/library:flex-row"
        : data.userWorkKind ? "pb-11" : "flex flex-col gap-x-9 pb-11 @min-[981px]/library:flex-row"}>
        <div className="@container min-w-0 flex-1">
          <div
            className="flex flex-wrap items-center gap-x-5 gap-y-1 py-2.5"
            aria-label={t("library.toolbar")}
          >
            {!data.userWorkKind ? <div
              className="flex flex-wrap items-center gap-3 text-sm font-semibold text-muted"
              aria-label={t("library.sortLabel")}
            >
              <span className="text-[13px]">{t("library.sort")}</span>
              {([
                { value: "id", label: t("library.default") },
                { value: "title", label: t("library.title") },
                { value: "release", label: t("library.release") },
                { value: "views", label: t("library.views") },
                { value: "players", label: t("library.players") },
                { value: "comments", label: t("library.comments") },
                { value: "favorites", label: t("library.favorites") },
              ] as const).map(({ value, label }) => (
                <Link
                  rel={value === "id" && !hasFilters ? undefined : "nofollow"}
                  className={
                    sort === value
                      ? "min-h-8 py-1.5 text-primary"
                      : "min-h-8 py-1.5 hover:text-foreground"
                  }
                  aria-current={sort === value ? "true" : undefined}
                  to={gamesHref({
                    ...activeParams,
                    sort: value === "id" ? undefined : value,
                    page: undefined,
                  })}
                  key={value}
                >
                  {label}
                </Link>
              ))}
            </div> : null}
            <div
              className="ml-auto inline-flex overflow-hidden rounded-md border border-border bg-card text-[13px] font-semibold"
              aria-label={t("library.display")}
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={isListView}
                aria-label={t("library.listView")}
                className={
                  view === "list"
                    ? "min-h-8 gap-1.5 rounded-none bg-selected-strong px-3 text-[13px] text-selected-foreground hover:bg-selected-strong [&_svg]:size-3.5"
                    : "min-h-8 gap-1.5 rounded-none px-3 text-[13px] text-muted hover:bg-transparent hover:text-foreground [&_svg]:size-3.5"
                }
                onClick={() => setView("list")}
              >
                <List aria-hidden size={14} />
                <span className="max-[560px]:hidden">{t("library.list")}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={!isListView}
                aria-label={t("library.gridView")}
                className={
                  view === "grid"
                    ? "min-h-8 gap-1.5 rounded-none border-l border-border bg-selected-strong px-3 text-[13px] text-selected-foreground hover:bg-selected-strong [&_svg]:size-3.5"
                    : "min-h-8 gap-1.5 rounded-none border-l border-border px-3 text-[13px] text-muted hover:bg-transparent hover:text-foreground [&_svg]:size-3.5"
                }
                onClick={() => setView("grid")}
              >
                <LayoutGrid aria-hidden size={14} />
                <span className="max-[560px]:hidden">{t("library.grid")}</span>
              </Button>
            </div>
          </div>
          {showActiveFilters && !isFavoriteLibrary && hasFilters ? (
            <LibraryActiveFilters data={data} basePath={basePath} />
          ) : null}
          {works.length > 0 ? (
            <section
              aria-label={isListView ? t("library.gameList") : t("library.gameGrid")}
              className={
                isListView
                  ? "divide-y divide-border border-y border-border"
                  : "grid grid-cols-2 gap-x-2.5 gap-y-3 @min-[609px]:grid-cols-3 @min-[609px]:gap-3.5 @min-[889px]:grid-cols-4 @min-[889px]:gap-4"
              }
            >
              {works.map((work) => {
                const occurredAt = data.occurredTimes?.[work.id];
                const favorite = isFavoriteLibrary ? data.favoriteDetails?.[work.id] : null;
                const details = occurredAt ? isFavoriteLibrary ? (
                  <FavoriteEntryDetails occurredAt={occurredAt} tags={favorite?.tags ?? []} basePath={basePath} />
                ) : (
                  <p className="mt-1 break-words text-xs text-muted">{t("library.lastPlayed", { date: formatDate(occurredAt, { time: true, locale }) })}</p>
                ) : null;
                return (
                  <div className="min-w-0" key={work.id}>
                    <WorkCard work={work} action={renderWorkActions?.(work, isListView)}>
                      {isListView || !isFavoriteLibrary ? details : null}
                    </WorkCard>
                    {isFavoriteLibrary && !isListView ? details : null}
                    {favorite?.note ? (
                      <p className={`w-full whitespace-pre-wrap wrap-anywhere rounded-md border border-border bg-card px-2.5 py-1.5 text-[13px] leading-[1.6] text-black dark:text-foreground shadow-sm ${isListView ? "mb-3.5" : "mt-2"}`}>
                        {favorite.note}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </section>
          ) : (
            <EmptyState title={emptyTitle ?? t("search.emptyWorks")} />
          )}
          <PaginationLinks
            basePath={basePath}
            page={page}
            pageSize={data.pageSize}
            params={activeParams}
            total={total}
          />
        </div>
        {isFavoriteLibrary ? <FavoriteTagSidebar
          tags={favoriteTags}
          selectedTag={selectedTag?.name ?? tag}
          basePath={basePath}
        /> : !data.userWorkKind ? <aside
          className="mt-5 shrink-0 rounded-lg border border-border bg-muted/5 p-3 @min-[981px]/library:sticky @min-[981px]/library:top-18.5 @min-[981px]/library:mt-1 @min-[981px]/library:w-[252px] @min-[981px]/library:self-start @min-[981px]/library:border-0 @min-[981px]/library:bg-transparent @min-[981px]/library:p-0"
          aria-label={sidebar ? t("library.browseTags") : t("library.filters")}
        >
          {sidebar ? sidebar(releaseFilter) : <>
            <FilterSection label={t("library.source")}>
              <FilterLink
                active={!original}
                href={gamesHref({
                  ...activeParams,
                  original: undefined,
                  page: undefined,
                })}
                label={t("library.all")}
              />
              <FilterLink
                active={original === "1"}
                href={gamesHref({
                  ...activeParams,
                  original: "1",
                  page: undefined,
                })}
                label={t("library.original")}
              />
              {/* <FilterLink
                active={original === "0"}
                href={gamesHref({
                  ...activeParams,
                  original: "0",
                  page: undefined,
                })}
                label={t("library.community")}
              /> */}
            </FilterSection>
            <FilterSection label={t("library.duration")}>
              {(["", ...WORK_REFERENCE_DURATIONS] as const).map((value) => (
                <FilterLink
                  key={value}
                  active={referenceDuration === value}
                  href={gamesHref({
                    ...activeParams,
                    duration: value || undefined,
                    page: undefined,
                  })}
                  label={value ? referenceDurationLabel(value, locale) : t("library.all")}
                />
              ))}
            </FilterSection>
            <FilterSection label={t("library.language")}>
              <CollapsibleFilterLinks
                options={[
                  {
                    active: !language,
                    href: gamesHref({
                      ...activeParams,
                      language: undefined,
                      page: undefined,
                    }),
                    label: t("library.all"),
                    value: "all",
                  },
                  ...LANGUAGE_OPTIONS.map(({ value }) => ({
                    active: language === value,
                    href: gamesHref({
                      ...activeParams,
                      language: value,
                      page: undefined,
                    }),
                    label: value === "zh-CN" ? t("library.language.simplified") : languageLabel(value, locale),
                    fullLabel: languageLabel(value, locale),
                    value,
                  })),
                ]}
                visibleCount={3}
              />
            </FilterSection>
            {releaseFilter}
            <FilterSection label={t("library.tags")}>
              <Link className="py-1.5 text-sm text-primary hover:underline" to="/tags">{t("library.allTags")}</Link>
            </FilterSection>
          </>}
        </aside> : null}
      </div>
    </div>
  );
}

type FilterOptionLink = {
  active: boolean;
  href: string;
  label: string;
  fullLabel?: string;
  value: string;
};

function CollapsibleFilterLinks({
  options,
  visibleCount,
}: {
  options: readonly FilterOptionLink[];
  visibleCount: number;
}) {
  const t = useMessages();
  const visibleOptions = options.slice(0, visibleCount);
  const overflowOptions = options.slice(visibleCount);

  return (
    <>
      {visibleOptions.map((option) => (
        <FilterLink
          active={option.active}
          href={option.href}
          key={option.value}
          label={option.label}
          fullLabel={option.fullLabel}
        />
      ))}
      {overflowOptions.length > 0 ? (
        <details
          className="group contents"
          open={overflowOptions.some((option) => option.active)}
        >
          <summary className="order-last inline-flex min-h-8 cursor-pointer list-none items-center rounded-md px-2.5 text-sm font-medium text-primary hover:bg-primary/10 [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">{t("library.expand")}</span>
            <span className="hidden group-open:inline">{t("library.collapse")}</span>
          </summary>
          {overflowOptions.map((option) => (
            <FilterLink
              active={option.active}
              href={option.href}
              key={option.value}
              label={option.label}
              fullLabel={option.fullLabel}
            />
          ))}
        </details>
      ) : null}
    </>
  );
}

export function FilterSection({
  label,
  moreHref,
  action,
  children,
}: {
  label: string;
  moreHref?: string;
  action?: ReactNode;
  children: React.ReactNode;
}) {
  const t = useMessages();
  const headingId = useId();
  return (
    <section
      className="border-b border-border py-3 last:border-b-0"
      aria-labelledby={headingId}
    >
      <div className="mb-2 flex items-center justify-between gap-2 rounded-md bg-card px-3 py-1.5">
        <h3
          className="m-0 min-w-0 wrap-anywhere font-display text-base font-normal"
          id={headingId}
        >
          {label}
        </h3>
        {action}
        {moreHref ? (
          <Link
            className="shrink-0 whitespace-nowrap text-xs font-semibold text-primary hover:text-accent"
            to={moreHref}
          >
            {t("library.more")}
          </Link>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-1.5 gap-y-1">{children}</div>
    </section>
  );
}

export function FilterLink({
  active,
  href,
  label,
  fullLabel,
}: {
  active: boolean;
  href: string;
  label: string;
  fullLabel?: string;
}) {
  return (
    <Link
      rel={href.startsWith("/games?") && isFilteredGameList(new URLSearchParams(href.split("?")[1])) ? "nofollow" : undefined}
      aria-current={active ? "true" : undefined}
      aria-label={fullLabel !== label ? fullLabel : undefined}
      className={
        active
          ? "inline-flex min-h-8 items-center rounded-md bg-selected px-2.5 text-sm font-bold text-selected-foreground"
          : "inline-flex min-h-8 items-center rounded-md px-2.5 text-sm font-medium text-primary hover:bg-primary/10"
      }
      to={href}
    >
      {label}
    </Link>
  );
}

function FilterChip({ href, label }: { href: string; label: string }) {
  return (
    <Link
      className="inline-flex min-h-8 items-center rounded-full border border-primary/30 bg-primary/5 px-2.5 text-xs font-bold text-primary hover:border-primary"
      to={href}
    >
      {label}{" "}
      <span className="ml-1" aria-hidden="true">
        ×
      </span>
    </Link>
  );
}

function libraryHref(basePath: string, params: Record<string, string | undefined>) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) query.set(key, value);
  });
  const text = query.toString();
  return text ? `${basePath}?${text}` : basePath;
}

export function LibraryActiveFilters({ data, basePath }: { data: GameLibraryData; basePath: string }) {
  const t = useMessages();
  const locale = useUiLocale();
  const { activeParams, engine, referenceDuration, uploader, uploaderName, tag, selectedTag,
    character, selectedCharacter, language, original } = data;
  const gamesHref = (params: Record<string, string | undefined>) => libraryHref(basePath, params);
  return (
    <div
      className="mb-5 flex flex-wrap items-center gap-2 text-sm"
      aria-label={t("library.active")}
    >
      <span className="font-bold text-muted">{t("library.active")}</span>
      <Link
        className="font-bold text-accent hover:underline"
        to={basePath}
      >
        {t("library.clear")}
      </Link>
      {engine !== "all" ? (
        <FilterChip
          href={gamesHref({ ...activeParams, engine: undefined })}
          label={t("library.engineChip", { value: engineLabel(engine, locale) })}
        />
      ) : null}
      {referenceDuration ? <FilterChip
        href={gamesHref({ ...activeParams, duration: undefined })}
        label={t("library.durationChip", { value: referenceDuration === "custom" ? t("library.custom") : referenceDurationLabel(referenceDuration, locale) })}
      /> : null}
      {data.release ? <FilterChip
        href={gamesHref({ ...activeParams, release: undefined })}
        label={t("library.releaseChip", { value: releasePeriodLabel(data.release, locale) })}
      /> : null}
      {uploader ? (
        <FilterChip
          href={gamesHref({ ...activeParams, uploader: undefined })}
          label={t("library.uploaderChip", { value: uploaderName || uploader })}
        />
      ) : null}
      {tag ? (
        <FilterChip
          href={gamesHref({ ...activeParams, tag: undefined })}
          label={t("library.tagChip", { value: selectedTag?.name ?? tag })}
        />
      ) : null}
      {data.genre ? (
        <FilterChip
          href={gamesHref({ ...activeParams, genre: undefined })}
          label={t("library.genreChip", { value: data.genre })}
        />
      ) : null}
      {character ? (
        <FilterChip
          href={gamesHref({ ...activeParams, character: undefined })}
          label={t("library.characterChip", { value: selectedCharacter ? characterName(locale, selectedCharacter) : character })}
        />
      ) : null}
      {language ? (
        <FilterChip
          href={gamesHref({ ...activeParams, language: undefined })}
          label={t("library.languageChip", { value: languageLabel(language, locale) })}
        />
      ) : null}
      {original ? (
        <FilterChip
          href={gamesHref({ ...activeParams, original: undefined })}
          label={original === "1" ? t("library.original") : t("library.community")}
        />
      ) : null}
    </div>
  );
}
