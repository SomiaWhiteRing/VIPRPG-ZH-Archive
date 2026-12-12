import type { AppRuntime } from "./runtime";
import { browsePublicCreators } from "./db/creator-library";
import { stringParam } from "@/lib/params";

const PAGE_SIZE = 30;

export async function readCreatorsPage(runtime: AppRuntime, params: Record<string, string | string[] | undefined>) {
  const query = stringParam(params.q).trim();
  const sort: "name" | "works" =
    stringParam(params.sort) === "works" ? "works" : "name";
  const result = await browsePublicCreators(runtime, {
    query,
    sort,
    page: Number(stringParam(params.page) || "1"),
    pageSize: PAGE_SIZE,
  });

  return { locale: runtime.uiLocale, query, sort, result };
}
