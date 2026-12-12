import { loadCatalogNavigation, useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { FilterLink, FilterSection, GameLibrary, LibraryActiveFilters } from "@/app/components/library/game-library";
import { TagCloud } from "@/app/components/library/tag-cloud";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { normalizeEntityName } from "@/lib/entity-name";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { TagSource } from "@/lib/user-tags";
import { useSyncExternalStore, type ReactNode } from "react";
import type { ClientLoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import type { loader } from "./page.server";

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
