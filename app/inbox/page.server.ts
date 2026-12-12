import { preserveUiLocale } from "@/lib/i18n/locale";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { canResolveInboxRequests, listInboxItemsForUser } from "@/app/.server/db/inbox";
import { redirectPage } from "@/app/.server/http/page-response";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { forumPage } from "@/lib/forum";
import type { InboxCategory } from "@/lib/inbox";
import { inboxCategory, inboxHref } from "@/lib/inbox";
import type { LoaderFunctionArgs } from "react-router";
import { canReviewWorkMaintainerRequests } from '@/app/.server/db/work-maintainers';
import { hasPermission } from "@/lib/authz/permissions";
import { webPushConfiguration } from "@/app/.server/push/service";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const params = await searchParams;
  const category = inboxCategory(params.category);
  const page = forumPage(params.page);
  const currentUser = await requireAccountUser(runtime, inboxHref(category, page));
  const source = new URL(args.request.url);
  const canResolve = canResolveInboxRequests(currentUser) || hasPermission(currentUser, "forum.content.moderate_any") || await canReviewWorkMaintainerRequests(runtime, currentUser);
  if (category === "pending" && !canResolve)
    redirectToInbox(source, "all");
  const result = await listInboxItemsForUser(runtime, currentUser, {
    category,
    page,
  });
  if (page !== result.page)
    redirectToInbox(source, category, result.page);

  return { locale: runtime.uiLocale, category, canResolve, result, userId: currentUser.id, preferences: currentUser.preferences,
    pushPublicKey: webPushConfiguration(runtime.env)?.publicKey ?? null };
}

function redirectToInbox(source: URL, category: InboxCategory, page?: number): never {
  const target = preserveUiLocale(new URL(inboxHref(category, page), source), source);
  return redirectPage(target.pathname + target.search);
}
