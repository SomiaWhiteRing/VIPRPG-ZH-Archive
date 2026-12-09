import { getCurrentUser } from "@/app/.server/auth/current-user";
import { redirectPage } from "@/app/.server/http/page-response";
import type { AppRuntime } from "@/app/.server/runtime";

export async function requireAccountUser(
  runtime: AppRuntime,
  nextPath: string,
) {
  const user = await getCurrentUser(runtime);
  if (!user) {
    redirectPage(`/login?next=${encodeURIComponent(nextPath)}`, runtime.request);
  }
  return user;
}

export { parseAccountPage } from "@/lib/params";
