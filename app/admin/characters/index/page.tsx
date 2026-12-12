import { buttonVariants } from "@/app/components/ui/button";
import { PageHeader } from "@/app/components/ui/page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { CharacterIndexEditor } from "./editor";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.characterIndex.title"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

export default function CharacterIndexAdminPage() {
  const t = useMessages();
  const { user, params, renderData0 } = useLoaderData<typeof loader>();
  return (
    <main>
      <PageHeader
        compact
        title={t("admin.characterIndex.title")}
        actions={
          <>
            <Link
              className={buttonVariants({ variant: "outline" })}
              to="/admin/characters"
            >
              {t("admin.characterIndex.profiles")}
            </Link>
            <Link
              className={buttonVariants({ variant: "outline" })}
              to="/characters"
              target="_blank"
            >
              {t("admin.characterIndex.publicIndex")}
            </Link>
          </>
        }
      />
      <CharacterIndexEditor
        permissionKeys={user.permissionKeys}
        initialData={renderData0}
        initialCharacterId={Number(params.character) || undefined}
        initialCategoryId={
          typeof params.category === "string" ? params.category : undefined
        }
      />
    </main>
  );
}
