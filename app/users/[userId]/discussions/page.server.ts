import { parseAccountPage } from "@/app/.server/auth/account-user";
import { getForumRuntime } from "@/app/.server/forum/context";
import { publicUserDiscussions } from "@/app/.server/forum/user-discussions";
import { requirePublicProfileSection } from "@/app/.server/public-user";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params, searchParams } = routeInput(args);

  const user = await requirePublicProfileSection(
    runtime,
    (await params).userId,
    "discussions",
  );
  const page = parseAccountPage((await searchParams).page);
  const result = await publicUserDiscussions(
    getForumRuntime(runtime),
    user.id,
    { page, locale: runtime.uiLocale },
  );

  return { locale: runtime.uiLocale, user, result };
}
