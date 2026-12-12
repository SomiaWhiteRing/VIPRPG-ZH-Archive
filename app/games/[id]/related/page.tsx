import { BackLink } from "@/app/components/ui/back-link";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageHeader } from "@/app/components/ui/page-header";
import { WorkRelationGuide } from "@/app/components/work/work-relation-guide";
import { GameLibraryListRow } from "@/app/games/game-library-list-row";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { publicRelationLabel } from "../public-relations";
import { translate } from "@/lib/i18n/core";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [loaderData?.title || translate(locale, "work.detail"), translate(locale, "work.related")],
  }, error, locale);
};

export default function WorkRelatedPage() {
  const t = useMessages();
  const locale = useUiLocale();
  const { workId, title, relations } = useLoaderData<typeof loader>();
  const groups = new Map<string, typeof relations>();
  for (const relation of relations) {
    const group = groups.get(relation.type);
    if (group) group.push(relation);
    else groups.set(relation.type, [relation]);
  }

  return (
    <main className="mx-auto w-[min(1180px,calc(100vw-2rem))] py-5 sm:py-8">
      <PageHeader
        actions={
          <>
            <WorkRelationGuide />
            <BackLink href={`/games/${workId}#sec-relations`} label={t("relation.backToWork")} />
          </>
        }
        subtitle={title}
        title={t("work.related")}
      />
      {
        relations.length ? (
          <div className="grid gap-7">
            {Array.from(groups, ([type, items], index) => (
              <section key={type} aria-labelledby={`relation-group-${index}`}>
                <header className="flex items-baseline gap-3 border-b border-border pb-3">
                  <h2 className="m-0 font-display text-xl font-bold" id={`relation-group-${index}`}>{publicRelationLabel(type, locale)}</h2>
                </header>
                <ol className="divide-y divide-border border-b border-border">
                  {items.map((item) => (
                    <li key={item.key}>
                      <GameLibraryListRow work={item.work} />
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ) : <EmptyState title={t("work.noRelated")} />
      }
    </main>
  );
}
