import { CatalogListRow } from "@/app/catalogs/catalog-list-row";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { BackLink } from "@/app/components/ui/back-link";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "work.sidebar.catalogs");
  return pageMetaDescriptors({
    title: loaderData?.title ? [loaderData.title, title] : title,
    page: loaderData?.result.page,
  }, error, locale);
};

export default function WorkCatalogsPage() {
  const t = useMessages();
  const { workId, result } = useLoaderData<typeof loader>();
  return (
    <PageContainer>
      <PageHeader
        actions={<BackLink href={`/games/${workId}#catalog-card`} label={t("relation.backToWork")} />}
        title={t("work.sidebar.catalogs")}
      />
      {result.items.length ? (
        <ul className="divide-y divide-border border-b border-border">
          {result.items.map((catalog) => (
            <li key={catalog.id}><CatalogListRow catalog={catalog} /></li>
          ))}
        </ul>
      ) : <EmptyState title={t("work.catalogsEmpty")} />}
      <PaginationLinks
        basePath={`/games/${workId}/catalogs`}
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
      />
    </PageContainer>
  );
}
