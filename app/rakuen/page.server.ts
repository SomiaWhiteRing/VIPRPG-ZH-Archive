import { getCurrentUser } from "@/app/.server/auth/current-user";
import { listRakuenPages } from "@/app/.server/db/rakuen";
import { runtimeContext } from "@/app/.server/router-context";
import { data, type LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const url = new URL(args.request.url);
  const runtime = args.context.get(runtimeContext);
  const viewer = await getCurrentUser(runtime);
  const result = await listRakuenPages(runtime, url.searchParams.get("type") ?? "all", Number(url.searchParams.get("page") ?? 1), viewer?.id);
  return data({ ...result, locale: runtime.uiLocale }, { headers: { "Cache-Control": "private, no-store" } });
}
