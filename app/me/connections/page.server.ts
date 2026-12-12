import { translate } from "@/lib/i18n/core";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { listOwnUserFollows } from "@/app/.server/db/user-follows";
import { runtimeContext } from "@/app/.server/router-context";
import type { FollowDirection } from "@/lib/dto/db/user-follows";
import { data, type LoaderFunctionArgs } from "react-router";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const url = new URL(request.url);
  const user = await requireAccountUser(runtime, `/me/connections${url.search}`);
  const view = url.searchParams.get("view") ?? "following";
  if (view !== "following" && view !== "followers") throw new Response(translate(runtime.uiLocale, "timeline.error.followType"), { status: 400 });
  return data({
    locale: runtime.uiLocale,
    displayName: user.displayName,
    view: view as FollowDirection,
    hasCursor: !!url.searchParams.get("cursor"),
    page: await listOwnUserFollows(runtime, user, view, url.searchParams.get("cursor")),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
