import { requireAccountUser } from "@/app/.server/auth/account-user";
import { readShowcase } from "@/app/.server/db/showcase";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";

export async function loader({ context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const user = await requireAccountUser(runtime, "/me/showcase");
  return { locale: runtime.uiLocale, userId: user.id, snapshot: await readShowcase(runtime, user.id) };
}
