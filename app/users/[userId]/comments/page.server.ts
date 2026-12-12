import { parseCommentTargetKind } from "@/lib/comment-target";
import { parseAccountPage } from "@/lib/params";
import { searchUserComments } from "@/app/.server/db/work-community";
import { requirePublicProfileSection } from "@/app/.server/public-user";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  if (runtime.catalogShell) return { shell: true as const, locale: runtime.uiLocale, displayName: runtime.catalogSubjectName };
  const { params, searchParams } = routeInput(args);
  const user = await requirePublicProfileSection(
    runtime,
    (await params).userId,
    "comments",
  );
  const filters = await searchParams;
  const page = parseAccountPage(filters.page);
  const kind = parseCommentTargetKind(filters.kind);
  const result = await searchUserComments(runtime, {
    userId: user.id,
    publicOnly: true,
    page,
    pageSize: 20,
    kind,
  });
  const base = `/users/${user.id}/comments`;
  return { shell: false as const, locale: runtime.uiLocale, displayName: user.displayName, page, result, base, kind };
}
