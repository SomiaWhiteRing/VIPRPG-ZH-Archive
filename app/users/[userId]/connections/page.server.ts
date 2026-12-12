import { data, type LoaderFunctionArgs } from "react-router";
import { listUserFollows } from "@/app/.server/db/user-follows";
import { requirePublicProfileSection } from "@/app/.server/public-user";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { runtimeContext } from "@/app/.server/router-context";
import type { FollowDirection } from "@/lib/dto/db/user-follows";

export async function loader({ request, context, params }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext), user = await requirePublicProfileSection(runtime, params.userId!, "friends");
  const query = new URL(request.url).searchParams, view = query.get("view") ?? "following";
  if (view !== "following" && view !== "followers") {
    throw data({ messageKey: "timeline.error.followType" }, { status: 400 });
  }
  const viewer = await getCurrentUser(runtime);
  return data({ locale: runtime.uiLocale, userId: user.id, displayName: user.displayName, isSelf: viewer?.id === user.id, view: view as FollowDirection, hasCursor: !!query.get("cursor"),
    page: await listUserFollows(runtime, user.id, view, query.get("cursor")) }, { headers: { "Cache-Control": "private, no-store" } });
}
