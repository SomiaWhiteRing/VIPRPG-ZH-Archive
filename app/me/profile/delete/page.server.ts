import { type LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { redirectPage } from "@/app/.server/http/page-response";
import { runtimeContext } from "@/app/.server/router-context";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await requireAccountUser(runtime, "/me/profile/delete");
  if (user.isBootstrapAdmin) redirectPage("/me/profile", args.request);
  return { email: user.email, locale: runtime.uiLocale };
}
