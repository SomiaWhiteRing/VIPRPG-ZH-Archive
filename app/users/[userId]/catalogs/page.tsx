import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { AccountEmpty } from "@/app/components/profile/account-content";
import { CatalogSummaryList } from "@/app/components/profile/catalog-summary-list";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "publicProfile.catalogs");
  const name = loaderData?.displayName;
  return pageMetaDescriptors({ title: name ? [name, title] : title, page: loaderData?.page }, error, locale);
};

export default function PublicCatalogs() {
  const t = useMessages();
  const { page, result, base } = useLoaderData<typeof loader>();
  return (
    <section aria-label={t("timeline.feed.kind.catalog")}>
      {result.items.length ? (
        <CatalogSummaryList items={result.items} />
      ) : (
        <AccountEmpty>{t("publicProfile.noCatalogs")}</AccountEmpty>
      )}
      <PaginationLinks
        basePath={base}
        page={page}
        pageSize={result.pageSize}
        total={result.total}
      />
    </section>
  );
}
