import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getWorkGenreGroup, listWorkGenreGroups } from "@/app/.server/db/work-genres";
import { runtimeContext } from "@/app/.server/router-context";
import { parseAdminPage } from "@/app/.server/admin-list-params";
import { WORK_GENRE_MAX_LENGTH } from "@/lib/work-genre";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  await requirePagePermission(runtime, "/admin/genres", "genre.manage");
  const params = new URL(args.request.url).searchParams;
  const query = (params.get("q") ?? "").trim().slice(0, WORK_GENRE_MAX_LENGTH);
  const source = (params.get("source") ?? "").trim().slice(0, WORK_GENRE_MAX_LENGTH);
  const target = (params.get("target") ?? "").trim().slice(0, WORK_GENRE_MAX_LENGTH);
  const page = parseAdminPage(params.get("page") ?? undefined);
  const result = await listWorkGenreGroups(runtime, query, page);
  const sourceMembers = source ? await getWorkGenreGroup(runtime, source) : [];
  const targetMembers = target ? await getWorkGenreGroup(runtime, target) : [];
  return { query, source, target, page, result, sourceMembers, targetMembers, locale: runtime.uiLocale };
}
