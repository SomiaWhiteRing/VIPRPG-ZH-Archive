import { requireAccountUser } from "@/app/.server/auth/account-user";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  await requireAccountUser(runtime, "/me/emojis");
  return { locale: runtime.uiLocale };
}
