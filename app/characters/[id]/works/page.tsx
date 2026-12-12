import { loadCreditNavigation } from "@/app/components/work/credit-navigation";
import { useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { translate } from "@/lib/i18n/core";
import { CreditWorkBrowser } from "@/app/components/work/credit-work-browser";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";
import { CharacterWorkList } from "@/app/characters/character-work-list";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { ClientLoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export async function clientLoader({ request, params, serverLoader }: ClientLoaderFunctionArgs) {
  const page = await loadCreditNavigation(request, "character", params.id!);
  return page?.kind === "character" ? { ...page, shell: false as const } : serverLoader<typeof loader>();
}

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [(loaderData?.shell ? loaderData.name : loaderData?.character.primaryName) || translate(locale, "core.nav.characters"), translate(locale, "character.works")], page: loaderData?.shell ? Number(new URLSearchParams(location.search).get("page")) : loaderData?.page }, error, locale);
};

export default function CharacterWorksPage() {
  const result = useLoaderData<typeof clientLoader>();
  useCatalogRevalidation(result.shell, true);
  if (result.shell) return null;
  const { character, items, ...data } = result;
  return (
    <CreditWorkBrowser key={character.id} {...data} items={items} subject="character" id={character.id} name={character.primaryName} overall={character.workCount}
      portrait={<CharacterPortrait portrait={character.portrait} displayName={character.primaryName} size={48} className="size-12 text-2xl" />}>
      <CharacterWorkList works={items} characterName={character.primaryName} standalone />
    </CreditWorkBrowser>
  );
}
