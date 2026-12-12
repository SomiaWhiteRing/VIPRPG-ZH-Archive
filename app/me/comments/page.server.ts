import { parseCommentTargetKind } from "@/lib/comment-target";
import { parseAccountPage, requireAccountUser } from "@/app/.server/auth/account-user";
import { searchUserComments } from "@/app/.server/db/work-community";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const filters = await searchParams;
  const page = parseAccountPage(filters.page);
  const kind = parseCommentTargetKind(filters.kind);
  const query = new URLSearchParams();
  if (kind) query.set("kind", kind);
  if (page > 1) query.set("page", String(page));
  const user = await requireAccountUser(
    runtime,
    `/me/comments${query.size ? `?${query}` : ""}`,
  );
  const result = await searchUserComments(runtime, {
    userId: user.id,
    page,
    pageSize: 20,
    kind,
  });

  return { locale: runtime.uiLocale, page, result, kind };
}
