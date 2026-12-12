import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";
import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getAdminImportJob } from "@/app/.server/db/admin-observability";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const id = parsePageId((await params).importJobId);
  await requirePagePermission(
    runtime,
    `/admin/import-jobs/${id}`,
    "system.dashboard.read",
  );
  const job = await getAdminImportJob(runtime, id);
  if (!job) throwNotFound();

  return { job, locale: runtime.uiLocale };
}
