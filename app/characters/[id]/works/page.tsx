import { loadCreditNavigation } from "@/app/components/work/credit-navigation";
import { useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { getCurrentUser } from "@/app/.server/auth/current-user";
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
import type { ClientLoaderFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return { shell: true as const, name: runtime.catalogSubjectName, locale: runtime.uiLocale };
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
  if (!await getCurrentUser(runtime)) result.items = result.items.filter(work => work.audience === "public");
  return { shell: false as const, ...result, sort, filters, locale: runtime.uiLocale };
}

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
