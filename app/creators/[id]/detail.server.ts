import { getCurrentUser } from "@/app/.server/auth/current-user";
import { browsePublicCreatorWorks } from "@/app/.server/db/creator-library";
import { listRootComments } from "@/app/.server/db/work-community";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { pickPageFields } from "@/app/.server/page-data";
import { canEditPublicCreator } from "@/lib/authz/creator-permissions";
import type { AppRuntime } from "@/app/.server/runtime";

export async function loadCreatorDetail(runtime: AppRuntime, rawId: string) {
  const id = parsePositiveId(rawId, "creator id");
  const currentUser = await getCurrentUser(runtime);
  const result = await browsePublicCreatorWorks(runtime, id, { page: 1, pageSize: 5 });
  if (!result) throwNotFound();
  const { creator, items: works } = result;

  const comments = await listRootComments(
    runtime,
    { kind: "creator", id },
    currentUser?.id ?? null,
    null,
  );

  return {
    locale: runtime.uiLocale,
    currentUser: pickPageFields(currentUser, ["id"]),
    canEdit: canEditPublicCreator(currentUser),
    creator,
    comments,
    works,
  };
}

export type CreatorDetailData = Awaited<ReturnType<typeof loadCreatorDetail>>;
