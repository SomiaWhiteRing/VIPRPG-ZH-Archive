import { requirePagePermission } from "@/app/.server/auth/authorize";
import { listAdminRoleEvents, searchAdminAuditLogs } from "@/app/.server/db/admin-audit";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { parseAdminPage, searchParam } from "@/app/.server/admin-list-params";
import { AUDIT_TARGET_LABELS } from "@/lib/entity-audit";
import { listDailyAuditReports } from "@/app/.server/db/audit-reports";
import type { LoaderFunctionArgs } from "react-router";
import { PAGE_SIZE } from "./page.shared";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  await requirePagePermission(runtime, "/admin/audit", "audit.read");
  const params = await searchParams;
  const query = searchParam(params.q);
  const eventType = searchParam(params.action);
  const rawTargetType = searchParam(params.targetType);
  const targetType = Object.hasOwn(AUDIT_TARGET_LABELS, rawTargetType) ? rawTargetType : "";
  const targetId = searchParam(params.targetId);
  const logIdText = searchParam(params.logId);
  const logId = /^\d+$/.test(logIdText) && Number.isSafeInteger(Number(logIdText)) && Number(logIdText) > 0 ? Number(logIdText) : undefined;
  const reportDate = searchParam(params.reportDate);
  const page = parseAdminPage(params.page);
  const [auditResult, roleEvents, dailyReports] = await Promise.all([
    searchAdminAuditLogs(runtime, {
      query,
      eventType,
      targetType,
      targetId,
      logId,
      page,
      pageSize: PAGE_SIZE,
    }),
    listAdminRoleEvents(runtime, 100),
    listDailyAuditReports(runtime, reportDate),
  ]);

  return { query, eventType, targetType, targetId, logId, page, auditResult, roleEvents, dailyReports, locale: runtime.uiLocale };
}
