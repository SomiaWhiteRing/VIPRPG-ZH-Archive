import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const user = await requireAccountUser(runtime, "/me/profile/email");
  const params = await searchParams;

  return { locale: runtime.uiLocale, user: pickPageFields(user, ["email"]), params };
}
