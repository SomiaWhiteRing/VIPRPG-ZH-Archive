import { parseAccountPage, requireAccountUser } from "@/app/.server/auth/account-user";
import { searchUploadedWorks } from "@/app/.server/db/game-library";
import { throwNotFound } from "@/app/.server/http/page-response";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { canAccessOwnWorks } from "@/lib/authz/permissions";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  const page = parseAccountPage((await searchParams).page);
  const user = await requireAccountUser(
    runtime,
    `/me/uploads${page > 1 ? `?page=${page}` : ""}`,
  );
  if (!canAccessOwnWorks(user)) throwNotFound();
  const result = await searchUploadedWorks(runtime, {
    userId: user.id,
    page,
    pageSize: 20,
  });

  return {
    page,
    locale: runtime.uiLocale,
    user: pickPageFields(user, ["id", "status", "permissionKeys"]),
    result,
  };
}
