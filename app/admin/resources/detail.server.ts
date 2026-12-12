import { requireBootstrapAdminPage } from "@/app/.server/auth/authorize";
import { runtimeContext } from "@/app/.server/router-context";
import { getEditor } from "@/app/.server/resources/data";
import { type LoaderFunctionArgs } from "react-router";

export async function loader({ context, params }: LoaderFunctionArgs) {
  const rt = context.get(runtimeContext);
  await requireBootstrapAdminPage(rt, `/admin/resources/${params.id}`);
  return { data: await getEditor(rt, params.id ?? ""), locale: rt.uiLocale };
}
