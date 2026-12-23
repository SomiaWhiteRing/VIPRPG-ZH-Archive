import { creditFilterKeys, type CreditFacets, type CreditFilters, type CreditMatch, type CreditOption, type CreditSubject } from "@/lib/work-credit-filters";

export const staffJob = "CASE WHEN s.role_key='other' AND s.role_label<>'' THEN 'custom:' || s.role_label ELSE s.role_key END";

export type CreditCondition = { sql: string; binds: (string | number)[] };

function workCondition(subject: CreditSubject, id: number, filters: CreditFilters): CreditCondition {
  const clauses: string[] = [];
  const binds: (number | string)[] = [];
  if (filters.character) {
    clauses.push("EXISTS (SELECT 1 FROM work_characters c WHERE c.work_id=w.id AND c.spoiler_level=0 AND c.character_id=?)");
    binds.push(filters.character);
  }
  if (filters.job) {
    clauses.push(`EXISTS (SELECT 1 FROM work_staff s WHERE s.work_id=w.id AND s.creator_id=? AND ${staffJob}=?)`);
    binds.push(id, filters.job);
  }
  if (filters.creator) {
    const relation = subject === "character" ? "s.role_key='author'" : "s.creator_id<>?";
    clauses.push(`EXISTS (SELECT 1 FROM work_staff s JOIN creators p ON p.id=s.creator_id WHERE s.work_id=w.id AND p.public_at IS NOT NULL AND s.creator_id=? AND ${relation})`);
    binds.push(filters.creator);
    if (subject === "creator") binds.push(id);
  }
  return { sql: clauses.map(clause => ` AND ${clause}`).join(""), binds };
}

export async function getCreditWorkFilters(db: D1Database, subject: CreditSubject, id: number, filters: CreditFilters, overall: number, membership?: "public_works" | "member_works") {
  const isCharacter = subject === "character";
  const condition = workCondition(subject, id, filters);
  const keys = creditFilterKeys[subject];
  if (overall <= 0) {
    const facets: CreditFacets = {};
    for (const key of keys) facets[key] = [];
    return { condition, facets, total: 0 };
  }
  const scopeCte = isCharacter
    ? "WITH scope(work_id) AS (SELECT DISTINCT work_id FROM work_characters WHERE character_id=?)"
    : "WITH scope(work_id) AS (SELECT DISTINCT work_id FROM work_staff WHERE creator_id=?)";
  const statements = keys.map(key => {
    const others = { ...filters };
    delete others[key];
    const rest = workCondition(subject, id, others);
    const order = `${membership ? "" : "count DESC,"}label COLLATE NOCASE,value`;
    const workIds = membership ? ",json_group_array(DISTINCT w.id) AS workIds" : "";
    if (key === "character") {
      // Evaluate the other filters once per work, then fetch names once per character.
      // Keep non-matches in the group so a selected option can still show zero.
      return db.prepare(`${scopeCte}, candidates AS MATERIALIZED (
          SELECT w.id,(1=1${rest.sql}) AS matched
          FROM scope CROSS JOIN ${membership ?? "member_works"} w ON w.id=scope.work_id
        ), totals AS (
          SELECT a.character_id,COUNT(DISTINCT w.id) FILTER (WHERE w.matched) AS count${workIds}
          FROM candidates w CROSS JOIN work_characters a ON a.work_id=w.id
          WHERE a.spoiler_level=0 GROUP BY a.character_id
        )
        SELECT CAST(ch.id AS TEXT) AS value,ch.primary_name AS label,ch.original_name AS originalName,
          COALESCE((SELECT group_concat(name,' ') FROM character_aliases WHERE character_id=ch.id),'') || ' ' || ch.original_name AS aliases,
          totals.count${membership ? ",totals.workIds" : ""}
        FROM totals JOIN characters ch ON ch.id=totals.character_id
        WHERE totals.count>0 OR CAST(ch.id AS TEXT)=? ORDER BY ${order}`)
        .bind(id, ...rest.binds, filters[key] ?? "");
    }
    const value = key === "job" ? staffJob : "CAST(p.id AS TEXT)";
    const label = key === "job" ? staffJob : "p.name";
    const aliases = key === "creator" ? "(SELECT group_concat(name,' ') FROM creator_aliases WHERE creator_id=p.id)" : "''";
    const extra = isCharacter ? "s.role_key='author'" : key === "job" ? "s.creator_id=?" : "s.creator_id<>?";
    const matched = rest.sql ? `CASE WHEN 1=1${rest.sql} THEN w.id END` : "w.id";
    return db.prepare(`${scopeCte}
      SELECT ${value} AS value,${label} AS label,COALESCE(${aliases},'') AS aliases,COUNT(DISTINCT ${matched}) AS count${workIds}
      FROM scope CROSS JOIN ${membership ?? "member_works"} w ON w.id=scope.work_id
      JOIN work_staff s ON s.work_id=w.id JOIN creators p ON p.id=s.creator_id
      WHERE p.public_at IS NOT NULL AND ${extra}
      GROUP BY value HAVING count>0 OR value=? ORDER BY ${order}`)
      .bind(id, ...rest.binds, ...(isCharacter ? [] : [id]), filters[key] ?? "");
  });
  if (condition.sql) {
    statements.push(
      db.prepare(`${scopeCte} SELECT COUNT(*) AS total FROM scope CROSS JOIN member_works w ON w.id=scope.work_id WHERE 1=1${condition.sql}`)
        .bind(id, ...condition.binds),
    );
  }
  const results = await db.batch(statements);
  const facets: CreditFacets = {};
  keys.forEach((key, i) => { facets[key] = results[i].results as CreditOption[]; });
  const total = condition.sql ? (results[keys.length].results[0] as { total: number }).total : overall;
  return { condition, facets, total };
}

export async function getMatchingStaff(db: D1Database, workIds: number[], creator?: string) {
  const matches: Record<number, CreditMatch[]> = {};
  if (!workIds.length || !creator) return matches;
  const rows = await db.prepare(`SELECT s.work_id AS workId,s.display_name AS name,${staffJob} AS job
    FROM work_staff s JOIN creators p ON p.id=s.creator_id
    WHERE s.work_id IN (${workIds.map(() => "?").join(",")}) AND p.public_at IS NOT NULL
    AND s.creator_id=?
    ORDER BY s.work_id,s.sort_order,s.role_key`).bind(...workIds, creator).all<CreditMatch & { workId: number }>();
  for (const row of rows.results) (matches[row.workId] ??= []).push({ name: row.name, job: row.job });
  return matches;
}
