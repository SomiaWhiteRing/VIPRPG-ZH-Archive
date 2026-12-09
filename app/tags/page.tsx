import { listCombinedTags } from "@/app/.server/db/user-work-tags";
import { loadGameLibrary } from "@/app/.server/game-library-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { loadCatalogNavigation, useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { FilterLink, FilterSection, GameLibrary, LibraryActiveFilters } from "@/app/components/library/game-library";
import { TagCloud } from "@/app/components/library/tag-cloud";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { normalizeEntityName } from "@/lib/entity-name";
import { stringParam } from "@/lib/params";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { TagSource } from "@/lib/user-tags";
import { useSyncExternalStore, type ReactNode } from "react";
import type { ClientLoaderFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { redirect, useLoaderData } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { preserveUiLocale } from "@/lib/i18n/locale";
import { useMessages } from "@/lib/i18n/react";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return { kind: "shell" as const, locale: runtime.uiLocale };
  const { searchParams } = routeInput(args);
  if (normalizeEntityName(stringParam(searchParams.tag))) {
    return { kind: "works" as const, fillCountIds: undefined, data: await loadGameLibrary(runtime, searchParams), locale: runtime.uiLocale };
  }

  const query = normalizeEntityName(stringParam(searchParams.q));
  if (query) {
    const params = new URLSearchParams({ q: query, scope: "tags" });
    if (searchParams.page) params.set("page", stringParam(searchParams.page));
    const source = new URL(args.request.url);
    const target = preserveUiLocale(new URL(`/search?${params}`, source), source);
    throw redirect(target.pathname + target.search);
  }
  return {
    kind: "tags" as const,
    locale: runtime.uiLocale,
    tags: await listCombinedTags(runtime),
  };
}

export async function clientLoader({ request, serverLoader }: ClientLoaderFunctionArgs) {
  if (normalizeEntityName(new URL(request.url).searchParams.get("tag") ?? "")) {
    const result = await loadCatalogNavigation(request, "tags");
    if (result) return { ...result, kind: "works" as const, locale: undefined };
  }
  return serverLoader<typeof loader>();
}

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const params = new URLSearchParams(location.search);
  return pageMetaDescriptors({
    title: loaderData?.kind === "works"
      ? translate(locale, "tags.ui.selected", { name: loaderData.data.selectedTag?.name ?? loaderData.data.tag })
      : loaderData?.kind === "shell" ? translate(locale, "tags.ui.selected", { name: normalizeEntityName(params.get("tag") ?? "") }) : translate(locale, "library.tags"),
    page: loaderData?.kind === "works" ? loaderData.data.page : loaderData?.kind === "shell" ? Number.parseInt(params.get("page") ?? "", 10) : undefined,
  }, error, locale);
};

const subscribe = () => () => {};
const hydrated = () => true;
const onServer = () => false;

export default function TagsPage() {
  const t = useMessages();
  const result = useLoaderData<typeof clientLoader>();
  useCatalogRevalidation(result.kind === "shell", result.kind === "shell" || (result.kind === "works" && !!result.data.catalogRevision));
  const interactive = useSyncExternalStore(subscribe, hydrated, onServer);
  if (result.kind === "shell") return null;
  if (result.kind === "works") {
    const { data } = result;
    if (data.publicEmpty && !interactive) {
      return <PageContainer><PageHeader title={t("tags.ui.selected", { name: data.selectedTag?.name ?? data.tag })} />
        <LibraryActiveFilters data={data} basePath="/tags" />
        <EmptyState title={t("search.emptyWorks")} />
        <TagSidebar source={data.tagSource} params={data.activeParams} releaseFilter={null} />
      </PageContainer>;
    }
    return (
      <PageContainer>
        <GameLibrary
          data={data}
          fillCountIds={result.fillCountIds}
          basePath="/tags"
          title={t("tags.ui.selected", { name: data.selectedTag?.name ?? data.tag })}
          sidebar={(releaseFilter) => <TagSidebar source={data.tagSource} params={data.activeParams} releaseFilter={releaseFilter} />}
          showActiveFilters={false}
        />
      </PageContainer>
    );
  }

  const { tags } = result;
  return (
    <PageContainer className="space-y-5">
      <PageHeader compact title={t("library.tags")} />
      {tags.length > 0 ? <TagCloud tags={tags} /> : <EmptyState title={t("tags.ui.empty")} />}
    </PageContainer>
  );
}

function TagSidebar({ source, params, releaseFilter }: {
  source: TagSource;
  params: Record<string, string | undefined>;
  releaseFilter: ReactNode;
}) {
  const t = useMessages();
  return (
    <>
      <FilterSection label={t("tags.ui.source")}>
        {(["all", "public", "user"] as const).map((value) => {
          const search = new URLSearchParams();
          for (const [key, item] of Object.entries(params)) if (item) search.set(key, item);
          search.delete("page");
          search.delete("tag_source");
          if (value !== "all") search.set("tag_source", value);
          return <FilterLink key={value} active={source === value} href={`/tags?${search}`} label={t(value === "all" ? "timeline.feed.allKinds" : `tags.ui.${value}`)} />;
        })}
      </FilterSection>
      {releaseFilter}
      <FilterSection label={t("library.tags")}>
        <Link className="py-1.5 text-sm text-primary hover:underline" to="/tags">{t("tags.ui.all")}</Link>
        <Link className="py-1.5 text-sm text-primary hover:underline" to="/games">{t("tags.ui.library")}</Link>
      </FilterSection>
    </>
  );
}
