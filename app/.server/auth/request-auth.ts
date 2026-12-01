import type { UserAccessRow, UserRow } from "../db/user-access";
import {
  USER_ACCESS_COLUMNS,
  USER_ACCESS_JOINS,
  USER_PROFILE_COLUMNS,
  mapUserAccessRows,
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
      `SELECT u.session_id,u.session_expires_at,${USER_PROFILE_COLUMNS},json_group_array(json_object(
        'role_id',u.role_id,'role_key',u.role_key,'role_name',u.role_name,
        'role_priority',u.role_priority,'role_kind',u.role_kind,'permission_key',u.permission_key
      )) AS access_json FROM (SELECT s.id AS session_id,unixepoch(s.expires_at) AS session_expires_at,${USER_ACCESS_COLUMNS}
    FROM user_sessions s JOIN users u ON u.id=s.user_id ${USER_ACCESS_JOINS}
    WHERE s.session_hash=? AND s.revoked_at IS NULL AND datetime(s.expires_at)>CURRENT_TIMESTAMP AND u.status='active'
    ORDER BY r.priority DESC,r.id,rp.permission_key) u GROUP BY u.session_id`,
    )
    .bind(hash)
    .first<UserRow & { session_id: number; session_expires_at: number; access_json: string }>();
  if (!row) return null;
  const grants = JSON.parse(row.access_json) as Array<Omit<UserAccessRow, keyof UserRow>>;
  const user = mapUserAccessRows(grants.map((grant) => ({ ...row, ...grant })))[0];
  return { user, sessionId: row.session_id, expiresAt: row.session_expires_at };
}
