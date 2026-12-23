import type { AppRuntime } from "@/app/.server/runtime";
import { parsePositiveId } from "@/app/.server/http/request";
import { getWebPlayArchive } from "@/app/.server/db/archive-downloads";
import { readWebPlayMetadata } from "@/app/.server/resources/web-play";
import { HttpError, json } from "@/lib/http";

export async function GET(runtime: AppRuntime, request: Request, context: { params: { workId: string } }) {
  const workId = parsePositiveId(context.params.workId, undefined, undefined, undefined, "relation.error.invalidWork");
  const record = await getWebPlayArchive(runtime, { workId });
  if (!record) throw new HttpError(404, "Archive version not found", undefined, "play.install.error.archiveUnavailable");
  return json(await readWebPlayMetadata(runtime, record, new URL(request.url).searchParams.get("installation") === "revision"));
}
