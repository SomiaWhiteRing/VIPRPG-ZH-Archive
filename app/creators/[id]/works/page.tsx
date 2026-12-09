import { loadCreditNavigation } from "@/app/components/work/credit-navigation";
import { useCatalogRevalidation } from "@/app/components/library/catalog-navigation";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { translate } from "@/lib/i18n/core";
import { readCreditFilters } from "@/lib/work-credit-filters";
import { getMatchingStaff } from "@/app/.server/db/work-credit-filters";
import { getD1 } from "@/app/.server/db/d1";
import { parseWorkCreditSort } from "@/lib/params";
import { CreditWorkBrowser } from "@/app/components/work/credit-work-browser";
import { CreatorPortrait } from "@/app/components/ui/creator-portrait";
import { browsePublicCreatorWorks } from "@/app/.server/db/creator-library";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import { CreatorWorkList } from "@/app/creators/creator-work-list";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { ClientLoaderFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return { shell: true as const, name: runtime.catalogSubjectName, locale: runtime.uiLocale };
  const id = parsePositiveId(args.params.id ?? "", "creator id");
  const { searchParams } = new URL(args.request.url);
  const sort = parseWorkCreditSort(searchParams.get("sort"));
  const filters = readCreditFilters(searchParams, "creator");
  const result = await browsePublicCreatorWorks(runtime, id, {
    page: Number(searchParams.get("page") || "1"),
    pageSize: 20,
    sort, filters,
  });
  if (!result) throwNotFound();
  if (!await getCurrentUser(runtime)) result.items = result.items.filter(work => work.audience === "public");
  const matchingStaff = await getMatchingStaff(getD1(runtime), result.items.map(work => work.workId), filters.creator);
  return { shell: false as const, ...result, sort, filters, matchingStaff, locale: runtime.uiLocale };
}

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
