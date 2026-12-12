import { runtimeContext } from "@/app/.server/router-context";
import { routeInput } from "@/app/.server/route-input";
import type { LoaderFunctionArgs } from "react-router";
import { sanitizeRedirectPath } from "@/app/.server/auth/redirect";

export async function loader(args: LoaderFunctionArgs) {
  const { searchParams } = routeInput(args);

  const params = Object.fromEntries(
    Object.entries(searchParams).map(([key, value]) => [
      key,
      Array.isArray(value) ? value[0] : value,
    ]),
  );
  const nextPath = sanitizeRedirectPath(params.next, "/login");

  return { params, nextPath, locale: args.context.get(runtimeContext).uiLocale };
}
