import { type LoaderFunctionArgs } from "react-router";
import { requireAdministratorPage } from "@/app/.server/auth/authorize";
import { getAdminNetplayMatch, getNetplayRecordingSummary } from "@/app/.server/db/admin-netplay-matches";
import { runtimeContext } from "@/app/.server/router-context";
import { MATCHES_PATH } from "./labels";

export async function loader({ context, params }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const id = params.matchId!;
  await requireAdministratorPage(runtime, `${MATCHES_PATH}/${id}`);
  const match = await getAdminNetplayMatch(runtime, id);
  if (!match) throw new Response(null, { status: 404 });
  const seats = await Promise.all(match.seats.map(async seat => ({
    ...seat, summary: await getNetplayRecordingSummary(runtime, id, seat.seat),
  })));
  return { ...match, seats, locale: runtime.uiLocale };
}
