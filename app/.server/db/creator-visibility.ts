export function creatorHasListedWorkSql(creatorId: string): string {
  return `EXISTS (
    SELECT 1 FROM work_staff ws
    JOIN member_works w ON w.id = ws.work_id
    WHERE ws.creator_id = ${creatorId}
  )`;
}

export function listedCreatorSql(alias: string): string {
  return `${alias}.public_at IS NOT NULL AND ${creatorHasListedWorkSql(`${alias}.id`)}`;
}
