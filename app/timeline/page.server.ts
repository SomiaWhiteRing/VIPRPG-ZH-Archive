import { data, type LoaderFunctionArgs } from "react-router";
import { readTimelinePage } from "@/app/.server/timeline/page-data";
import { runtimeContext } from "@/app/.server/router-context";

export async function loader({ url, context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  return data({ values: await readTimelinePage(runtime, url), locale: runtime.uiLocale }, { headers: { "Cache-Control": "private, no-store" } });
}
