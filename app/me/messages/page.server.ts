import type { LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { listDirectConversations } from "@/app/.server/db/messages";
import { parsePageId } from "@/app/.server/http/page-response";
import { runtimeContext } from "@/app/.server/router-context";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await requireAccountUser(runtime, "/me/messages");
  const before = new URL(args.request.url).searchParams.get("before");
  return { initial: await listDirectConversations(runtime, user, before === null ? undefined : parsePageId(before)), locale: runtime.uiLocale };
}
