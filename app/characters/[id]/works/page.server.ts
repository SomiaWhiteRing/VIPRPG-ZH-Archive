import { getCurrentUser } from "@/app/.server/auth/current-user";
import { readCreditFilters } from "@/lib/work-credit-filters";
import { parseWorkCreditSort } from "@/lib/params";
import { browsePublicCharacterWorks } from "@/app/.server/db/character-detail";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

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
