import { workTitle } from "@/lib/i18n/content-names";
import { getWorkRelationEditorCapabilities } from "@/app/.server/db/relations";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { getGameWorkRelations } from "@/app/.server/db/game-library";
import { redirectPage, throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const workId = parsePositiveId((await params).id, "work id");
  const user = await requireAccountUser(runtime, `/games/${workId}/relations`);
  const work = await getGameWorkRelations(runtime, workId);
  if (!work) throwNotFound();

  const capabilities = await getWorkRelationEditorCapabilities(runtime, workId, user);
  const canManage = Object.values(capabilities).some(Boolean);
  if (!canManage) redirectPage(`/games/${workId}`, args.request);

  const title = workTitle(runtime.uiLocale, work);
  const canCreate =
    capabilities.canCreateRelation || capabilities.canCreateTranslation;

  return {
    workId,
    locale: runtime.uiLocale,
    user: pickPageFields(user, ["id"]),
    work,
    capabilities,
    title,
    canCreate,
  };
}
