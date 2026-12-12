import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { listUserBlocks } from "@/app/.server/db/user-blocks";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const user = await requireAccountUser(runtime, "/me/privacy");
  const params = await searchParams;
  const profileSettings = [
    {
      name: "showBio",
      label: "work.intro",
      checked: user.profileVisibility.bio,
    },
    {
      name: "showShowcase",
      label: "account.nav.showcase",
      checked: user.profileVisibility.showcase,
    },
    {
      name: "showFriends",
      label: "account.privacy.friends",
      checked: user.profileVisibility.friends,
    },
    {
      name: "showFavorites",
      label: "favorite.label",
      checked: user.profileVisibility.favorites,
    },
    {
      name: "showHistory",
      label: "account.nav.history",
      checked: user.profileVisibility.history,
    },
    {
      name: "showCatalogs",
      label: "core.nav.catalogs",
      checked: user.profileVisibility.catalogs,
    },
    {
      name: "showComments",
      label: "work.stats.commentsShort",
      checked: user.profileVisibility.comments,
    },
    {
      name: "showDiscussions",
      label: "account.privacy.discussion",
      checked: user.profileVisibility.discussions,
    },
  ] as const;

  const blockedUsers = await listUserBlocks(runtime, user.id);
  return { locale: runtime.uiLocale, params, profileSettings, preferences: user.preferences, blockedUsers };
}
