import { workTitle } from "@/lib/i18n/content-names";
import { getGameWorkRelations, getPublicGameWorkSummaries } from "@/app/.server/db/game-library";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { getPublicRelationCards } from "../public-relations";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const workId = parsePositiveId(args.params.id ?? "", "work id");
  const work = await getGameWorkRelations(runtime, workId, "readable");
  if (!work) throwNotFound();

  const relations = getPublicRelationCards(work, runtime.uiLocale);
  const summaries = await getPublicGameWorkSummaries(runtime, relations.map((item) => item.workId));
  const byId = new Map(summaries.map((item) => [item.id, item]));

  return {
    workId,
    locale: runtime.uiLocale,
    title: workTitle(runtime.uiLocale, work),
    relations: relations.flatMap((item) => {
      const summary = byId.get(item.workId);
      return summary ? [{ ...item, work: summary }] : [];
    }),
  };
}
