import { workTitle } from "@/lib/i18n/content-names";
import { parseAccountPage } from "@/app/.server/auth/account-user";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { getGameWorkDetail } from "@/app/.server/db/game-library";
import { canPinWorkComments, listRootComments, listWorkCollections } from "@/app/.server/db/work-community";
import { listWorkTagSummaries } from "@/app/.server/db/user-work-tags";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { loadWorkOverviewSidebar } from "@/app/.server/work-overview-sidebar";
import { getPublicRelationCards } from "./public-relations";
import type { AppRuntime } from "@/app/.server/runtime";

export async function loadGameDetail(runtime: AppRuntime, rawId: string) {
  const id = parsePositiveId(rawId, "work id");
  const detail = await getGameWorkDetail(runtime, id);
  if (!detail) throwNotFound();
  const { work, community, isUploader } = detail;
  const publicWork = work.status === "published" && work.audience === "public";
  const currentUser = await getCurrentUser(runtime);
  const query = new URL(runtime.request.url).searchParams;
  const showCollections = query.get("tab") === "collections";
  const page = parseAccountPage(query.get("page") ?? undefined);
  const [sidebar, comments, tags, canPinComments, collections] = await Promise.all([
    loadWorkOverviewSidebar(runtime, id, currentUser, publicWork, isUploader, community),
    showCollections ? null : listRootComments(runtime, { kind: "work", id }, currentUser?.id ?? null, null),
    listWorkTagSummaries(runtime, id),
    showCollections ? false : canPinWorkComments(runtime, id, currentUser, isUploader),
    listWorkCollections(runtime, id, page, true, showCollections),
  ]);
  return {
    work,
    canonical: publicWork ? `${runtime.origin}/games/${work.id}` : undefined,
    locale: runtime.uiLocale,
    sidebar,
    canPinComments,
    title: workTitle(runtime.uiLocale, work),
    current: work.archiveVersions[0] ?? null,
    primaryMedia: work.coverBlobSha256,
    media: [...work.media].sort((a, b) => Number(b.role === "cover") - Number(a.role === "cover") || (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
    comments,
    collections,
    tags,
    relationCards: getPublicRelationCards(work, runtime.uiLocale),
  };
}

export type GameDetailData = Awaited<ReturnType<typeof loadGameDetail>>;
