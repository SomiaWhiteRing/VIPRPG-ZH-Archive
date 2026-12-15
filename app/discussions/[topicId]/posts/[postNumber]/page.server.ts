import { getForumRuntime } from "@/app/.server/forum/context";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { forumLocation, unavailableForumHistory } from "@/app/.server/forum/location";
import { redirectPage, throwNotFound } from "@/app/.server/http/page-response";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { HttpError } from "@/lib/http";
import { preserveUiLocale } from "@/lib/i18n/locale";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);
  const source = new URL(args.request.url);

  function redirectToForum(href: string): never {
    const target = preserveUiLocale(new URL(href, source), source);
    return redirectPage(target.pathname + target.search + target.hash);
  }

  const value = await params;
  if (
    ![value.topicId, value.postNumber].every(
      (id) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)),
    )
  )
    throwNotFound();
  const ctx = getForumRuntime(runtime);
  const topicId = Number(value.topicId);
  const target = { postNumber: Number(value.postNumber) };
  let href;
  try {
    href = (await forumLocation(ctx, topicId, target)).href;
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      const history = await unavailableForumHistory(ctx, await getCurrentUser(runtime), topicId, target);
      if (history) redirectToForum(history);
      throwNotFound();
    }
    throw error;
  }
  redirectToForum(href);

  return {};
}
