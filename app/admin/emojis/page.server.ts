import { requirePagePermission } from "@/app/.server/auth/authorize";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  await requirePagePermission(
    runtime,
    "/admin/emojis",
    "emoji.defaults.manage",
  );

  return { locale: runtime.uiLocale };
}
