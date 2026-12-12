import { listPublicResources } from "@/app/.server/resources/data";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";

export async function loader({ context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  return { resources: await listPublicResources(runtime), locale: runtime.uiLocale };
}
