import type { UserAccessRow, UserRow } from "../db/user-access";
import {
  USER_ACCESS_JOINS,
  USER_PROFILE_COLUMNS,
  mapUserGrants,
} from "../db/user-access";
import { getSessionTokenFromCookieHeader, hashSessionToken } from "./session-token";

const sessions = new WeakMap<Request, ReturnType<typeof findActiveSessionByHash>>();

export function loadRequestSession(db: D1Database, request: Request, token?: string) {
  const cached = sessions.get(request);
  if (cached) return cached;
  const cookieToken = token ?? getSessionTokenFromCookieHeader(request.headers.get("cookie"));
  const session = cookieToken
    ? hashSessionToken(cookieToken).then((hash) => findActiveSessionByHash(db, hash))
    : Promise.resolve(null);
  sessions.set(request, session);
  return session;
}

export async function findActiveSessionByHash(db: D1Database, hash: string) {
  // Return the user profile once, instead of repeating it for every permission.
  const row = await db
    .prepare(
      `SELECT s.id AS session_id,unixepoch(s.expires_at) AS session_expires_at,${USER_PROFILE_COLUMNS},
        (SELECT json_group_array(json_object(
          'role_id',g.role_id,'role_key',g.role_key,'role_name',g.role_name,
          'role_priority',g.role_priority,'role_kind',g.role_kind,'permission_key',g.permission_key
        )) FROM (
          SELECT r.id AS role_id,r.key AS role_key,r.name AS role_name,r.priority AS role_priority,
            r.kind AS role_kind,rp.permission_key
          FROM (SELECT 1) anchor ${USER_ACCESS_JOINS}
          ORDER BY r.priority DESC,r.id,rp.permission_key
        ) g) AS access_json
       FROM user_sessions s JOIN users u ON u.id=s.user_id
       WHERE s.session_hash=? AND u.external_auth_id NOT GLOB 'toy-gyokuro:*' AND s.revoked_at IS NULL AND datetime(s.expires_at)>CURRENT_TIMESTAMP AND u.status='active'`,
    )
    .bind(hash)
    .first<UserRow & { session_id: number; session_expires_at: number; access_json: string }>();
  if (!row) return null;
  const grants = JSON.parse(row.access_json) as Array<Omit<UserAccessRow, keyof UserRow>>;
  const user = mapUserGrants(row, grants);
  return { user, sessionId: row.session_id, expiresAt: row.session_expires_at };
}
