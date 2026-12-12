import { requireBootstrapAdminPage } from "@/app/.server/auth/authorize";
import { runtimeContext } from "@/app/.server/router-context";
import { listResources } from "@/app/.server/resources/data";
import { type LoaderFunctionArgs } from "react-router";

export async function loader({ context }: LoaderFunctionArgs) {
  const rt = context.get(runtimeContext);
  await requireBootstrapAdminPage(rt, "/admin/resources");
  return { locale: rt.uiLocale, resources: await listResources(rt, true) };
}
