import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { getOwnedWorkForEdit } from "@/app/.server/db/game-library";
import { listPublicWorkMaintainers } from '@/app/.server/db/work-maintainers';
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { loadUploadSuggestions } from "@/app/.server/upload-suggestions";
import { hasPermission } from "@/lib/authz/permissions";
import { type LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params, searchParams } = routeInput(args);

  const workId = parsePageId((await params).workId);
  const fromGameDetail = (await searchParams).from === "game";
  const user = await requireAccountUser(
    runtime,
    `/me/uploads/${workId}${fromGameDetail ? "?from=game" : ""}`,
  );
  if (!hasPermission(user, "work.update_own")) throwNotFound();
  const work = await getOwnedWorkForEdit(runtime, workId, user);
  if (!work) throwNotFound();
  const suggestions = await loadUploadSuggestions(runtime);

  return {
    user: pickPageFields(user, ["id", "displayName", "status", "permissionKeys"]),
    work,
    locale: runtime.uiLocale,
    suggestions,
    fromGameDetail,
    maintainers: await listPublicWorkMaintainers(runtime, workId),
  };
}
