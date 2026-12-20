import { BackLink } from "@/app/components/ui/back-link";
import { GameCast } from "../credits";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageHeader } from "@/app/components/ui/page-header";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  const title = translate(locale, "work.cast");
  return pageMetaDescriptors({ title: loaderData?.title ? [loaderData.title, title] : title }, error, locale);
};

export default function WorkCharactersPage() {
  const t = useMessages();
  const { workId, title, characters } = useLoaderData<typeof loader>();
  return (
    <main className="mx-auto w-[min(1180px,calc(100vw-2rem))] py-5 sm:py-8">
      <PageHeader
        actions={<BackLink href={`/games/${workId}#sec-cast`} label={t("relation.backToWork")} />}
        subtitle={title}
        title={t("work.cast")}
      />
      {characters.length ? (
        <div aria-label={t("work.castList")} className="flex flex-wrap gap-x-2.5 gap-y-5">
          <GameCast characters={characters} />
        </div>
      ) : <EmptyState title={t("work.castEmpty")} />}
    </main>
  );
}
