import { requirePublicUser } from "@/app/.server/public-user";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { readUserBlockSettings } from "@/app/.server/db/user-blocks";
import { readInteractionRestrictions } from "@/app/.server/db/interaction-restrictions";
import { listUserFollows, readFollowSummary } from "@/app/.server/db/user-follows";
import { listTimeline } from "@/app/.server/db/timeline";
import { hasProfileOverviewSections } from "@/lib/user-profile";
import { hasPermission } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";
import { data, matchPath } from "react-router";
import { overviewPath } from "./layout.shared";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return data({ shell: true as const, displayName: runtime.catalogSubjectName, locale: runtime.uiLocale },
    { headers: { "Cache-Control": "private, no-store" } });
  const { params } = routeInput(args);

  const user = await requirePublicUser(runtime, (await params).userId);

  const viewer = await getCurrentUser(runtime);
  const isOverview = Boolean(matchPath(overviewPath, args.url.pathname));
  const [followSummary, friends, timeline, blockSettings, interactionRestrictions] = await Promise.all([
    readFollowSummary(runtime, user.id, viewer),
    isOverview && user.profileVisibility.friends ? listUserFollows(runtime, user.id, "following", null, 15) : null,
    isOverview ? listTimeline(runtime, { actorUserId: user.id, viewerId: viewer?.id, limit: hasProfileOverviewSections(user.profileVisibility) ? 5 : 10 }) : null,
    viewer && viewer.id !== user.id ? readUserBlockSettings(runtime, viewer.id, user.id) : null,
    viewer && viewer.id !== user.id ? readInteractionRestrictions(runtime.db, viewer.id, user.id) : null,
  ]);
  return data({ shell: false as const, locale: runtime.uiLocale, user, viewerId: viewer?.id ?? null, canMessage: !!viewer && viewer.id !== user.id && user.canReceivePrivateMessages && hasPermission(viewer, "message.send"), followSummary, friends, timelineItems: timeline?.items ?? null, isOverview, blockSettings, interactionRestrictions }, { headers: { "Cache-Control": "private, no-store" } });
}
