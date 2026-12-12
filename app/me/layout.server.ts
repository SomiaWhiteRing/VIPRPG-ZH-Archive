import { getCurrentUser } from "@/app/.server/auth/current-user";
import { pickPageFields } from "@/app/.server/page-data";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const user = await getCurrentUser(runtime);

  return {
    locale: runtime.uiLocale,
    user: pickPageFields(user, [
      "avatarBlobSha256",
      "displayName",
      "id",
      "status",
      "permissionKeys",
    ]),
  };
}
