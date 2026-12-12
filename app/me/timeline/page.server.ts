import { data, type LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { readTimelineSettings } from "@/app/.server/db/timeline";
import { runtimeContext } from "@/app/.server/router-context";
import { hasPermission } from "@/lib/authz/permissions";

export async function loader({ context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const user = await requireAccountUser(runtime, "/me/timeline");
  return data({ locale: runtime.uiLocale, userId: user.id, canRecord: hasPermission(user, "timeline.use"), settings: await readTimelineSettings(runtime, user.id) }, { headers: { "Cache-Control": "private, no-store" } });
}
