import { searchCatalogsForOwner } from "@/app/.server/db/catalogs";
import { previewPublicUserWorks } from "@/app/.server/db/game-library";
import { searchUserComments } from "@/app/.server/db/work-community";
import { readShowcase } from "@/app/.server/db/showcase";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { getForumRuntime } from "@/app/.server/forum/context";
import { previewPublicUserDiscussions } from "@/app/.server/forum/user-discussions";
import { requirePublicUser } from "@/app/.server/public-user";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const user = await requirePublicUser(runtime, (await params).userId);
  const base = `/users/${user.id}`;
  const visibility = user.profileVisibility;
  const showcaseEntries = visibility.showcase
    ? (await readShowcase(runtime, user.id)).entries.filter(
        (entry) => entry.target !== null,
      )
    : [];
  const viewer = await getCurrentUser(runtime);
  const includeCounts = viewer?.preferences.showGameCardInteractionData ?? false;
  const [played, favorites, catalogs, comments, discussions] =
    await Promise.all([
      visibility.history
        ? previewPublicUserWorks(runtime, user.id, "played", includeCounts)
        : null,
      visibility.favorites
        ? previewPublicUserWorks(runtime, user.id, "favorite", includeCounts)
        : null,
      visibility.catalogs
        ? searchCatalogsForOwner(runtime, { userId: user.id, pageSize: 3 }, "preview")
        : null,
      visibility.comments
        ? searchUserComments(runtime, {
            userId: user.id,
            publicOnly: true,
            pageSize: 3,
          }, "preview")
        : null,
      visibility.discussions
        ? previewPublicUserDiscussions(getForumRuntime(runtime), user.id, 3, runtime.uiLocale)
        : null,
    ]);
  const hasVisibleSections =
    showcaseEntries.length > 0 ||
    visibility.history ||
    visibility.favorites ||
    visibility.catalogs ||
    visibility.comments ||
    visibility.discussions;

  return {
    locale: runtime.uiLocale,
    displayName: user.displayName,
    showcaseEntries,
    canEditShowcase: viewer?.id === user.id,
    base,
    played,
    favorites,
    catalogs,
    comments,
    discussions,
    hasVisibleSections,
  };
}
