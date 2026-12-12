import { requireBootstrapAdminPage } from "@/app/.server/auth/authorize";
import { readHomeRecommendations } from "@/app/.server/db/home-recommendations";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";

export async function loader({ context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  await requireBootstrapAdminPage(runtime, "/admin/home-recommendations");
  return { locale: runtime.uiLocale, works: await readHomeRecommendations(runtime) };
}
