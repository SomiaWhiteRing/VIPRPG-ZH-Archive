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
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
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
  const matchingStaff = await getMatchingStaff(getD1(runtime), result.items.map(work => work.workId), filters.creator);
  return { ...result, sort, filters, matchingStaff, locale: runtime.uiLocale };
}

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [loaderData?.creator.name || translate(locale, "work.credit.author"), translate(locale, "creator.credits")], page: loaderData?.page }, error, locale);
};

export default function CreatorWorksPage() {
  const { creator, items, matchingStaff, ...data } = useLoaderData<typeof loader>();
  return (
    <CreditWorkBrowser key={creator.id} {...data} items={items} subject="creator" id={creator.id} name={creator.name} overall={creator.workCreditCount}
      portrait={<CreatorPortrait avatarBlobSha256={creator.avatarBlobSha256} name={creator.name} size={48} decorative className="size-12 text-2xl" />}>
      <CreatorWorkList works={items} creatorName={creator.name} matchingStaff={matchingStaff} standalone />
    </CreditWorkBrowser>
  );
}
