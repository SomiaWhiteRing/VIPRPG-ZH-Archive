import { applySession, getCurrentUser } from "@/app/.server/auth/current-user";
import { assertSameOrigin, SameOriginError } from "@/app/.server/auth/origin";
import { activeSessionSql } from "./request-auth";
import { getSessionTokenFromCookieHeader, hashSessionToken } from "./session-token";
import { parseUiLanguagePreference } from "@/lib/account-preferences";
import type { AppRuntime } from "@/app/.server/runtime";
import type { ArchiveUser } from "@/lib/dto/db/user-access";
import { json } from "@/lib/http";

export type AuthSuccess = {
  user: ArchiveUser;
};

export type AuthFailure = {
  response: Response;
};

export function checkRequestOrigin(runtime: AppRuntime, request: Request): AuthFailure | undefined {
  try {
    assertSameOrigin(runtime, request);
  } catch (error) {
    if (!(error instanceof SameOriginError)) throw error;
    return {
      response: json({ ok: false, error: error.message }, { status: 403 }),
    };
  }
}

export function authenticationRequired(): AuthFailure {
  return { response: json({ ok: false, error: "Authentication required" }, { status: 401 }) };
}

export async function requireUser(runtime: AppRuntime, request: Request): Promise<AuthSuccess | AuthFailure> {
  const failure = checkRequestOrigin(runtime, request);
  if (failure) return failure;
  const user = await getCurrentUser(runtime);
  return user ? { user } : authenticationRequired();
}

// Read a small, server-defined projection in the same statement as the live
// session check. The viewer is never shared across requests. Bind input from ?2.
export async function requireSessionData<T>(
  runtime: AppRuntime,
  request: Request,
  columns: string,
  ...values: (string | number | null)[]
): Promise<{ userId: number; data: T } | AuthFailure> {
  const failure = checkRequestOrigin(runtime, request);
  if (failure) return failure;
  const token = getSessionTokenFromCookieHeader(request.headers.get("cookie"));
  if (!token) return authenticationRequired();
  const row = await runtime.db.prepare(`WITH viewer AS MATERIALIZED (
      SELECT u.id,s.id AS sessionId,unixepoch(s.expires_at) AS expiresAt,u.ui_language
      ${activeSessionSql}
    ) SELECT viewer.*,${columns} FROM viewer`)
    .bind(await hashSessionToken(token), ...values)
    .first<T & { id: number; sessionId: number; expiresAt: number; ui_language: string }>();
  if (!row) return authenticationRequired();
  const { id, sessionId, expiresAt, ui_language, ...data } = row;
  applySession(runtime, token, { sessionId, expiresAt }, parseUiLanguagePreference(ui_language));
  return { userId: id, data: data as T };
}
