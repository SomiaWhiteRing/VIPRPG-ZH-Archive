import type { ArchiveUser } from "@/lib/dto/db/user-access";
import type { AppRuntime } from "../runtime";
import { memoizeRequest } from "../runtime";
import { getSessionTokenFromCookieHeader } from "./session-token";
import { loadRequestSession } from "./request-auth";
import type { SessionIdentity } from "./session";
import { requestUiLocale } from "@/lib/i18n/locale";
export type AuthContext = {
  session: SessionIdentity;
  user: ArchiveUser;
  roleKeys: readonly string[];
  permissionKeys: ArchiveUser["permissionKeys"];
  maxRolePriority: number;
  isBootstrapAdmin: boolean;
};
export function getAuthContext(
  runtime: AppRuntime,
): Promise<AuthContext | null> {
  return memoizeRequest(runtime, "auth", async () => {
    const token = getSessionTokenFromCookieHeader(runtime.request.headers.get("cookie"));
    if (!token) return null;
    const match = await loadRequestSession(runtime.db, runtime.request, token);
    if (!match) return null;
    runtime.sessionCookieRefresh = { token, sessionId: match.sessionId, expiresAt: match.expiresAt };
    const user = match.user;
    runtime.uiLocale = requestUiLocale(runtime.request, user.preferences.uiLanguage);
    return {
      session: { id: match.sessionId, userId: user.id },
      user,
      roleKeys: user.roleKeys,
      permissionKeys: user.permissionKeys,
      maxRolePriority: user.maxRolePriority,
      isBootstrapAdmin: user.isBootstrapAdmin,
    };
  });
}
export async function getCurrentUser(
  runtime: AppRuntime,
): Promise<ArchiveUser | null> {
  return (await getAuthContext(runtime))?.user ?? null;
}
