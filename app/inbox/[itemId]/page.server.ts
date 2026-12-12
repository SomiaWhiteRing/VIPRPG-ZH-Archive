import { requireAccountUser } from "@/app/.server/auth/account-user";
import { preserveUiLocale } from "@/lib/i18n/locale";
import { getInboxItemForUser, inboxTargetLocation } from "@/app/.server/db/inbox";
import { redirectPage, throwNotFound } from "@/app/.server/http/page-response";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { HttpError } from "@/lib/http";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const { itemId } = await params;
  if (!/^[1-9]\d*$/.test(itemId) || !Number.isSafeInteger(Number(itemId)))
    throwNotFound();
  const user = await requireAccountUser(runtime, `/inbox/${itemId}`);
  const item = await getInboxItemForUser(runtime, Number(itemId), user).catch(
    (error: unknown) => {
      if (error instanceof HttpError && error.status === 404) throwNotFound();
      throw error;
    },
  );
  const location = await inboxTargetLocation(runtime, item);
  if (location) {
    const source = new URL(args.request.url);
    const target = preserveUiLocale(new URL(location.href, source), source);
    target.searchParams.set("inbox", String(item.id));
    redirectPage(target.pathname + target.search + target.hash);
  }

  return { item, locale: runtime.uiLocale };
}
