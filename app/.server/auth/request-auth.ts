import type { RoleGrants, UserRow } from "../db/user-access";
import {
  USER_PROFILE_COLUMNS,
  mapUserGrants,
  roleGrantSql,
  userRoleSql,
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

export const activeSessionSql = `FROM user_sessions s JOIN users u ON u.id=s.user_id
  WHERE s.session_hash=?1 AND u.external_auth_id NOT GLOB 'toy-gyokuro:*'
    AND s.revoked_at IS NULL AND datetime(s.expires_at)>CURRENT_TIMESTAMP AND u.status='active'`;

export async function findActiveSessionByHash(db: D1Database, hash: string) {
  const row = await db
    .prepare(
      `SELECT s.id AS session_id,unixepoch(s.expires_at) AS session_expires_at,${USER_PROFILE_COLUMNS},
        (SELECT json_group_array(json_object(
          'role_id',r.id,'role_key',r.key,'role_name',r.name,
          'role_priority',r.priority,'role_kind',r.kind,
          'permission_keys',json((SELECT json_group_array(rp.permission_key) FROM role_permissions rp WHERE ${roleGrantSql}))
        ) ORDER BY r.priority DESC,r.id) FROM roles r WHERE ${userRoleSql}) AS access_json
       ${activeSessionSql}`,
    )
    .bind(hash)
    .first<UserRow & { session_id: number; session_expires_at: number; access_json: string }>();
  if (!row) return null;
  const grants = JSON.parse(row.access_json) as RoleGrants[];
  const user = mapUserGrants(row, grants);
  return { user, sessionId: row.session_id, expiresAt: row.session_expires_at };
}
