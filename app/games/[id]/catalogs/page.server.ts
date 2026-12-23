import { workTitle } from "@/lib/i18n/content-names";
import { parseAccountPage } from "@/app/.server/auth/account-user";
import { paginateCatalogsContainingWork } from "@/app/.server/db/catalogs";
import { getReadableWorkHeader } from "@/app/.server/db/game-library";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const workId = parsePositiveId(args.params.id ?? "", "work id");
  const work = await getReadableWorkHeader(runtime, workId);
  if (!work) throwNotFound();
  const page = parseAccountPage(new URL(args.request.url).searchParams.get("page") ?? undefined);
  const result = await paginateCatalogsContainingWork(runtime, workId, page);
  return { workId, title: workTitle(runtime.uiLocale, work), result, locale: runtime.uiLocale };
}
