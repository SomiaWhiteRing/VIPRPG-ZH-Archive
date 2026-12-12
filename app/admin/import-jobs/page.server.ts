import { requirePagePermission } from "@/app/.server/auth/authorize";
import { searchAdminImportJobs } from "@/app/.server/db/admin-observability";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { STATUSES } from "./page.shared";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  await requirePagePermission(
    runtime,
    "/admin/import-jobs",
    "system.dashboard.read",
  );
  const params = await searchParams;
  const page = positive(
    Array.isArray(params.page) ? params.page[0] : params.page,
  );
  const rawStatus = Array.isArray(params.status)
    ? params.status[0]
    : params.status;
  const status = STATUSES.some((value) => value === rawStatus)
    ? rawStatus
    : "all";
  const result = await searchAdminImportJobs(runtime, {
    page,
    pageSize: 50,
    status,
  });

  return { page, status, result, locale: runtime.uiLocale };
}

function positive(value: string | undefined): number {
  const parsed = Number.parseInt(value || "1", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}
