import { redirectPage } from "@/app/.server/http/page-response";
import { routeInput } from "@/app/.server/route-input";
import { forumHref } from "@/lib/forum";
import { parseUiLocale, UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const { searchParams } = routeInput(args);

  const params = await searchParams;
  redirectPage(
    forumHref("/search", {
      scope: "discussions",
      q: params.q,
      page: params.page,
      [UI_LOCALE_PARAM]: parseUiLocale(new URL(args.request.url).searchParams.get(UI_LOCALE_PARAM)),
    }),
  );

  return {};
}
