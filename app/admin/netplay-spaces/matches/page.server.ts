import { TZDateMini } from "@date-fns/tz/date/mini";
import { type LoaderFunctionArgs } from "react-router";
import { requireAdministratorPage } from "@/app/.server/auth/authorize";
import { listAdminNetplayMatches } from "@/app/.server/db/admin-netplay-matches";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { parseAdminPage, searchParam } from "@/app/.server/admin-list-params";
import { DISPLAY_TIME_ZONE, formatExactTimestamp } from "@/lib/format";
import { END_REASONS, MATCHES_PATH } from "./labels";
import { PAGE_SIZE } from "./page.shared";

function filterTime(value: string) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!parts) return;
  const [year, month, day, hour, minute] = parts.slice(1).map(Number);
  const date = new TZDateMini(year, month - 1, day, hour, minute, DISPLAY_TIME_ZONE);
  if (!Number.isFinite(date.getTime())) return;
  const timestamp = formatExactTimestamp(date.toISOString()).slice(0, 16).replace(" ", "T");
  if (timestamp === value) return date.getTime();
}

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  await requireAdministratorPage(runtime, MATCHES_PATH);
  const { searchParams: params } = routeInput(args);
  const player = searchParam(params.q).slice(0, 80);
  const from = searchParam(params.from);
  const to = searchParam(params.to);
  const fromMs = filterTime(from);
  const toMs = filterTime(to);
  const rawReason = searchParam(params.reason);
  const reason = Object.hasOwn(END_REASONS, rawReason) ? rawReason : "";
  const result = await listAdminNetplayMatches(runtime, {
    player, from: fromMs, until: toMs === undefined ? undefined : toMs + 60_000, reason,
    page: parseAdminPage(params.page), pageSize: PAGE_SIZE,
  });
  return { player, from: fromMs === undefined ? "" : from, to: toMs === undefined ? "" : to, reason, ...result, locale: runtime.uiLocale };
}
