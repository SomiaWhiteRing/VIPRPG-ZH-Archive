import { data, type LoaderFunctionArgs } from "react-router";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { readHomePage } from "@/app/.server/home-page-data";
import { readTimelinePage } from "@/app/.server/timeline/page-data";
import { runtimeContext } from "@/app/.server/router-context";

export async function loader({ url, context }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const viewer = await getCurrentUser(runtime);
  if (viewer?.preferences.timelineAsHomepage) {
    return data({ mode: "timeline" as const, values: await readTimelinePage(runtime, url), locale: runtime.uiLocale }, { headers: { "Cache-Control": "private, no-store" } });
  }
  return data({ mode: "explore" as const, values: await readHomePage(runtime), canonical: `${runtime.origin}/`, locale: runtime.uiLocale }, { headers: { "Cache-Control": "private, no-store" } });
}
