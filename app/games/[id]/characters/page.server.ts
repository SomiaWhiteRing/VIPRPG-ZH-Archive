import { workTitle } from "@/lib/i18n/content-names";
import { getGameWorkCharacters } from "@/app/.server/db/game-library";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const workId = parsePositiveId(args.params.id ?? "", "work id");
  const work = await getGameWorkCharacters(runtime, workId);
  if (!work) throwNotFound();
  return { workId, title: workTitle(runtime.uiLocale, work), characters: work.characters, locale: runtime.uiLocale };
}
