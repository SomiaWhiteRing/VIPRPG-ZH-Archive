import { parseAccountPage } from "@/app/.server/auth/account-user";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { getPublishedArchiveDownloadRecord } from "@/app/.server/db/archive-downloads";
import { getGameWorkDetail } from "@/app/.server/db/game-library";
import { readWebPlayMetadata } from "@/app/.server/resources/web-play";
import { canPinWorkComments, listWorkCollections, getWorkCommunitySummary, listRootComments } from "@/app/.server/db/work-community";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const { workId: rawWorkId } = await params;
  let workId: number;

  try {
    workId = parsePositiveId(rawWorkId, "work id");
  } catch {
    throwNotFound();
  }

  const work = await getGameWorkDetail(runtime, workId, "play");
  if (!work) throwNotFound();

  const current = work.archiveVersions.find((archive) => archive.isCurrent);
  if (!current) throwNotFound();

  const record = await getPublishedArchiveDownloadRecord(runtime, current.id);
  if (!record || record.workId !== work.id) throwNotFound();

  const currentUser = await getCurrentUser(runtime);

  const query = new URL(args.request.url).searchParams;
  const showCollections = query.get("tab") === "collections";
  const page = parseAccountPage(query.get("page") ?? undefined);
  const [community, comments, canPinComments, collections] = await Promise.all([
    getWorkCommunitySummary(runtime, work.id, currentUser?.id ?? null),
    showCollections ? null : listRootComments(
      runtime,
      { kind: "work", id: work.id },
      currentUser?.id ?? null,
      null,
    ),
    showCollections ? false : canPinWorkComments(runtime, work.id, currentUser),
    listWorkCollections(runtime, work.id, page, true, showCollections),
  ]);

  const metadata = await readWebPlayMetadata(runtime, record);

  if (runtime.publicDocumentVersion) {
    runtime.temporaryPlayIdentity = [metadata.netplayEndpoint, metadata.gyokuroLegacyEndpoint, ...Object.values(metadata.netplaySpaces ?? {})]
      .some(endpoint => endpoint?.includes("/identity/"));
  }
  return {
    archiveId: record.id,
    locale: runtime.uiLocale,
    currentUser: pickPageFields(currentUser, ["id"]),
    work: pickPageFields(work, ["id", "originalTitle", "chineseTitle", "coverBlobSha256", "engineFamily", "language",
      "usesUnsupportedManiac", "aliases", "creators", "genre", "referenceDuration", "moreInfo", "maintainers",
      "originalReleaseDate", "originalReleasePrecision", "downloadSizeBytes"]),
    community,
    comments,
    canPinComments,
    collections,
    current,
    metadata,
  };
}
