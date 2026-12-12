import { BackLink } from "@/app/components/ui/back-link";
import { PageHeader } from "@/app/components/ui/page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { RelationCreateForm, RelationManager } from "../relation-editor";
import { useRouteRefresh } from "@/app/components/use-route-refresh";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [loaderData?.title || translate(locale, "work.detail"), translate(locale, "relation.edit.title")],
  }, error, locale);
};

export default function WorkRelationsPage() {
  const t = useMessages();
  const { data, refresh } = useRouteRefresh(useLoaderData<typeof loader>());
  const { workId, user, work, capabilities, title, canCreate } =
    data;
  return (
    <main
      key={`${work.id}:${user.id}`}
      className="mx-auto w-[min(1180px,calc(100vw-2rem))] py-5 sm:py-8"
    >
      <PageHeader
        actions={
          <>
            <BackLink href={`/games/${workId}`} label={t("relation.backToWork")} />
            {canCreate ? (
              <RelationCreateForm
                canCreateRelation={capabilities.canCreateRelation}
                canCreateTranslation={capabilities.canCreateTranslation}
                language={work.language}
                workId={work.id}
                onSaved={refresh}
                excludedWorkIds={[
                  ...work.relations,
                  ...work.translations,
                  ...work.parallelTranslations,
                ].map((item) => item.workId)}
              />
            ) : null}
          </>
        }
        subtitle={title}
        title={t("relation.edit.title")}
      />
      <RelationManager
        {...capabilities}
        language={work.language}
        parallelTranslations={work.parallelTranslations}
        relations={work.relations}
        translations={work.translations}
        workId={work.id}
        onSaved={refresh}
      />
    </main>
  );
}
