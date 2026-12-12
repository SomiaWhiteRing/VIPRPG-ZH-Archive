import { requireAccountUser } from "@/app/.server/auth/account-user";
import { loadGameLibrary } from "@/app/.server/game-library-page";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const url = new URL(args.request.url);
  const user = await requireAccountUser(
    runtime,
    `/me/history${url.search}`,
  );
  const data = await loadGameLibrary(runtime, searchParams, { userId: user.id, kind: "played", publicOnly: false });
  return { ...data, locale: runtime.uiLocale };
}
