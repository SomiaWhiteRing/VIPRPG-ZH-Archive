import { SharedSection } from "@/app/documents/section";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { translate } from "@/lib/i18n/core";
import { GameDetail } from "./detail";
import { GameCredits } from "./credits";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: loaderData?.title || translate(locale, "work.detail"),
    alternates: { canonical: loaderData?.canonical },
  }, error, locale);
};

export default function GameDetailPage() {
  const data = useLoaderData<typeof loader>();
  return <GameDetail data={data} castCount={data.work.characters.length} relationCount={data.relationCards.length}>
    <SharedSection name="work-credits" inputs={[data.work.id, data.work.characters, data.relationCards]}>
      <GameCredits work={data.work} relationCards={data.relationCards} />
    </SharedSection>
  </GameDetail>;
}
