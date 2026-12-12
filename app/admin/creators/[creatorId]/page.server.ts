import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getCreatorForAdminEdit } from "@/app/.server/db/creator-library";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const { creatorId: rawCreatorId } = await params;
  const creatorId = parsePageId(rawCreatorId);
  const adminUser = await requirePagePermission(
    runtime,
    `/admin/creators/${creatorId}`,
    "creator.metadata.update_any",
  );
  const creator = await getCreatorForAdminEdit(runtime, creatorId);

  if (!creator) {
    throwNotFound();
  }

  return {
    adminUser: pickPageFields(adminUser, ["id", "status", "permissionKeys"]),
    creator,
    locale: runtime.uiLocale,
  };
}
