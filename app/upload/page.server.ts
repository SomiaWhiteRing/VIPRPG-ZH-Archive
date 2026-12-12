import { requireAccountUser } from "@/app/.server/auth/account-user";
import { pickPageFields } from "@/app/.server/page-data";
import { runtimeContext } from "@/app/.server/router-context";
import { loadUploadSuggestions } from "@/app/.server/upload-suggestions";
import { canPublishWork } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);

  const currentUser = await requireAccountUser(runtime, "/upload");

  const suggestions = canPublishWork(currentUser)
    ? await loadUploadSuggestions(runtime)
    : null;

  return {
    currentUser: pickPageFields(currentUser, [
      "id",
      "displayName",
      "permissionKeys",
    ]),
    suggestions,
    locale: runtime.uiLocale,
  };
}
