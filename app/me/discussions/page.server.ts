import { parseAccountPage, requireAccountUser } from "@/app/.server/auth/account-user";
import { getForumRuntime } from "@/app/.server/forum/context";
import { ownUserDiscussions } from "@/app/.server/forum/user-discussions";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const page = parseAccountPage((await searchParams).page);
  const user = await requireAccountUser(
    runtime,
    `/me/discussions${page > 1 ? `?page=${page}` : ""}`,
  );
  const result = await ownUserDiscussions(getForumRuntime(runtime), user, {
    page,
    locale: runtime.uiLocale,
  });

  return { locale: runtime.uiLocale, result };
}
