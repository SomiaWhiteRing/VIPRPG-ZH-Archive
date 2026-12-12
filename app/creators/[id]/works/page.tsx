import { loadCreditNavigation } from "@/app/components/work/credit-navigation";
import { useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { translate } from "@/lib/i18n/core";
import { CreditWorkBrowser } from "@/app/components/work/credit-work-browser";
import { CreatorPortrait } from "@/app/components/ui/creator-portrait";
import { CreatorWorkList } from "@/app/creators/creator-work-list";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { ClientLoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import type { loader } from "./page.server";

export async function clientLoader({ request, params, serverLoader }: ClientLoaderFunctionArgs) {
  const page = await loadCreditNavigation(request, "creator", params.id!);
  return page?.kind === "creator" ? { ...page, shell: false as const } : serverLoader<typeof loader>();
}

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [(loaderData?.shell ? loaderData.name : loaderData?.creator.name) || translate(locale, "work.credit.author"), translate(locale, "creator.credits")], page: loaderData?.shell ? Number(new URLSearchParams(location.search).get("page")) : loaderData?.page }, error, locale);
};

export default function CreatorWorksPage() {
  const result = useLoaderData<typeof clientLoader>();
  useCatalogRevalidation(result.shell, true);
  if (result.shell) return null;
  const { creator, items, matchingStaff, ...data } = result;
  return (
    <CreditWorkBrowser key={creator.id} {...data} items={items} subject="creator" id={creator.id} name={creator.name} overall={creator.workCreditCount}
      portrait={<CreatorPortrait avatarBlobSha256={creator.avatarBlobSha256} name={creator.name} size={48} decorative className="size-12 text-2xl" />}>
      <CreatorWorkList works={items} creatorName={creator.name} matchingStaff={matchingStaff} standalone />
    </CreditWorkBrowser>
  );
}
