import { requireAccountUser } from "@/app/.server/auth/account-user";
import { searchCatalogsForOwner } from "@/app/.server/db/catalogs";
import { searchUploadedWorks, searchUserWorks } from "@/app/.server/db/game-library";
import { searchUserComments } from "@/app/.server/db/work-community";
import { listOwnUserFollows } from "@/app/.server/db/user-follows";
import { getForumRuntime } from "@/app/.server/forum/context";
import { ownUserDiscussions } from "@/app/.server/forum/user-discussions";
import { pickPageFields } from "@/app/.server/page-data";
import { runtimeContext } from "@/app/.server/router-context";
import { canAccessOwnWorks } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const user = await requireAccountUser(runtime, "/me");
  const showUploads = canAccessOwnWorks(user);
  const [played, favorites, catalogs, comments, uploads, discussions, friends] =
    await Promise.all([
      searchUserWorks(runtime, {
        userId: user.id,
        kind: "played",
        publicOnly: false,
        pageSize: 4,
      }),
      searchUserWorks(runtime, {
        userId: user.id,
        kind: "favorite",
        publicOnly: false,
        pageSize: 4,
      }),
      searchCatalogsForOwner(runtime, { userId: user.id, pageSize: 3 }),
      searchUserComments(runtime, { userId: user.id, pageSize: 3 }),
      showUploads
        ? searchUploadedWorks(runtime, { userId: user.id, pageSize: 3 })
        : Promise.resolve(null),
      ownUserDiscussions(getForumRuntime(runtime), user, { pageSize: 3, locale: runtime.uiLocale }),
      listOwnUserFollows(runtime, user, "following", null, 15),
    ]);

  return {
    locale: runtime.uiLocale,
    user: pickPageFields(user, [
      "profileVisibility",
      "avatarBlobSha256",
      "displayName",
      "bio",
      "id",
      "status",
      "permissionKeys",
    ]),
    played,
    favorites,
    catalogs,
    comments,
    uploads,
    discussions,
    friends,
  };
}
