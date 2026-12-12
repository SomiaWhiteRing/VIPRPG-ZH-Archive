import { useMessages } from "@/lib/i18n/react";
import { CatalogListRow } from "@/app/catalogs/catalog-list-row";
import { CatalogCreateForm } from "@/app/catalogs/catalog-manager";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import type { loader } from "./page.server";

export function CatalogsView({ catalogs, isLoggedIn }: Awaited<ReturnType<typeof loader>>) {
  const t = useMessages();
  return (
    <PageContainer>
      <PageHeader
        compact
        title={t("core.nav.catalogs")}
        actions={
          isLoggedIn ? (
            <CatalogCreateForm />
          ) : (
            <Link to="/login?next=%2Fcatalogs">{t("catalog.loginCreate")}</Link>
          )
        }
      />
      {catalogs.length ? (
        <section
          aria-label={t("catalog.list")}
          className="mt-5 divide-y divide-border border-b border-border"
        >
          {catalogs.map((catalog) => (
            <CatalogListRow catalog={catalog} key={catalog.id} />
          ))}
        </section>
      ) : (
        <div className="mt-5">
          <EmptyState title={t("catalog.emptyPublic")} />
        </div>
      )}
    </PageContainer>
  );
}
