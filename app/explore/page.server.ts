import { type LoaderFunctionArgs } from "react-router";
import { readHomePage } from "@/app/.server/home-page-data";
import { runtimeContext } from "@/app/.server/router-context";

export async function loader({ context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  return { ...await readHomePage(runtime), canonical: `${runtime.origin}/explore`, locale: runtime.uiLocale };
}
