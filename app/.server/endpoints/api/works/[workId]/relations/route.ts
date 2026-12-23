import { requireAnyPermission } from "@/app/.server/auth/authorize";
import { createWorkRelation } from "@/app/.server/db/relations";
import { getWorkRelationEditorCapabilities } from "@/app/.server/db/relations";
import { getGameWorkRelations } from "@/app/.server/db/game-library";
import { requireUser } from "@/app/.server/auth/guards";
import { hasPermission } from "@/lib/authz/permissions";
import { parsePositiveId, readJsonObject } from "@/app/.server/http/request";
import type { AppRuntime } from "@/app/.server/runtime";
import { HttpError, json, jsonError } from "@/lib/http";

export async function GET(runtime: AppRuntime, request: Request, context: { params: { workId: string } }) {
  const auth = await requireUser(runtime, request);
  if ("response" in auth) return auth.response;
  try {
    const workId = parsePositiveId(context.params.workId, "work id");
    const work = await getGameWorkRelations(runtime, workId, hasPermission(auth.user, "work.metadata.update_any") ? "all" : "public");
    if (!work) throw new HttpError(404, "作品不存在", undefined, "comment.error.workMissing");
    return json({ ok: true, work, capabilities: await getWorkRelationEditorCapabilities(runtime, workId, auth.user) });
  } catch (error) {
    return jsonError("作品关联加载失败", error);
  }
}

export async function POST(
  runtime: AppRuntime,
  request: Request,
  context: { params: { workId: string } },
) {
  const auth = await requireAnyPermission(runtime, request, [
    "relation.create",
    "relation.create_any",
  ]);
  if ("response" in auth) return auth.response;
  try {
    const workId = parsePositiveId((await context.params).workId, "work id");
    const body = await readBody(request);
    const result = await createWorkRelation(
      runtime,
      {
        fromWorkId: workId,
        toWorkId: Number(body.targetWorkId),
        relationType: body.relationType as never,
      },
      auth.user,
    );
    return json({ ok: true, ...result }, { status: 201 });
  } catch (error) {
    return jsonError("Relation creation failed", error);
  }
}

async function readBody(request: Request): Promise<{
  targetWorkId?: number;
  relationType?: string;
}> {
  const body = await readJsonObject(request, "Invalid relation body");
  if (body.targetWorkId !== undefined && typeof body.targetWorkId !== "number")
    throw new HttpError(400, "Target work id must be a number", undefined, "relation.error.targetIdType");
  if (body.relationType !== undefined && typeof body.relationType !== "string")
    throw new HttpError(400, "Relation type must be a string", undefined, "relation.error.relationTypeValue");
  return body as {
    targetWorkId?: number;
    relationType?: string;
  };
}
