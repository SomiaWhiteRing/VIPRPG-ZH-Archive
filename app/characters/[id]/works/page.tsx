import { translate } from "@/lib/i18n/core";
import { readCreditFilters } from "@/lib/work-credit-filters";
import { parseWorkCreditSort } from "@/lib/params";
import { CreditWorkBrowser } from "@/app/components/work/credit-work-browser";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";
import { browsePublicCharacterWorks } from "@/app/.server/db/character-detail";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import { CharacterWorkList } from "@/app/characters/character-work-list";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const id = parsePositiveId(args.params.id ?? "", "character id");
  const { searchParams } = new URL(args.request.url);
  const sort = parseWorkCreditSort(searchParams.get("sort"));
  const filters = readCreditFilters(searchParams, "character");
  const result = await browsePublicCharacterWorks(runtime, id, {
    page: Number(searchParams.get("page") || "1"),
    pageSize: 20,
    sort, filters,
  });
  if (!result) throwNotFound();
  return { ...result, sort, filters, locale: runtime.uiLocale };
}

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [loaderData?.character.primaryName || translate(locale, "core.nav.characters"), translate(locale, "character.works")], page: loaderData?.page }, error, locale);
};

export default function CharacterWorksPage() {
  const { character, items, ...data } = useLoaderData<typeof loader>();
  return (
    <CreditWorkBrowser key={character.id} {...data} items={items} subject="character" id={character.id} name={character.primaryName} overall={character.workCount}
      portrait={<CharacterPortrait portrait={character.portrait} displayName={character.primaryName} size={48} className="size-12 text-2xl" />}>
      <CharacterWorkList works={items} characterName={character.primaryName} standalone />
    </CreditWorkBrowser>
  );
}
