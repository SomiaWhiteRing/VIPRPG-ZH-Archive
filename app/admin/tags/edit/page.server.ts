import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getTagForAdminEdit } from "@/app/.server/db/taxonomy-library";
import { throwNotFound } from "@/app/.server/http/page-response";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const name = new URL(args.request.url).searchParams.get("name") ?? "";
  await requirePagePermission(
    runtime,
    `/admin/tags/edit?name=${encodeURIComponent(name)}`,
    "tag.metadata.update_any",
  );
  const tag = await getTagForAdminEdit(runtime, name);

  if (!tag) {
    throwNotFound();
  }

  return { tag, locale: runtime.uiLocale };
}
