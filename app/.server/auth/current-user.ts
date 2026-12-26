import type { ArchiveUser } from "@/lib/dto/db/user-access";
import type { AppRuntime } from "../runtime";
import { memoizeRequest } from "../runtime";
import { getSessionTokenFromCookieHeader } from "./session-token";
import { loadRequestSession } from "./request-auth";
import type { SessionIdentity } from "./session";
import { requestUiLocale, type UiLanguagePreference } from "@/lib/i18n/locale";
export type AuthContext = {
  session: SessionIdentity;
  user: ArchiveUser;
  roleKeys: readonly string[];
  permissionKeys: ArchiveUser["permissionKeys"];
  maxRolePriority: number;
  isBootstrapAdmin: boolean;
};

export function applySession(runtime: AppRuntime, token: string, session: { sessionId: number; expiresAt: number }, language: UiLanguagePreference) {
  runtime.sessionCookieRefresh = { token, sessionId: session.sessionId, expiresAt: session.expiresAt };
  runtime.uiLocale = requestUiLocale(runtime.request, language);
}

export function getAuthContext(
  runtime: AppRuntime,
): Promise<AuthContext | null> {
  return memoizeRequest(runtime, "auth", async () => {
    const token = getSessionTokenFromCookieHeader(runtime.request.headers.get("cookie"));
    if (!token) return null;
    const match = await loadRequestSession(runtime.db, runtime.request, token);
    if (!match) return null;
    const user = match.user;
    applySession(runtime, token, match, user.preferences.uiLanguage);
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
