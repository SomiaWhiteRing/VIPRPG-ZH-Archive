import { preferredName } from "@/lib/i18n/content-names";
import { translate } from "@/lib/i18n/core";
import { parseAccountPage, requireAccountUser } from "@/app/.server/auth/account-user";
import { requireAnyPagePermission } from "@/app/.server/auth/authorize";
import { searchAdminAuditLogs } from "@/app/.server/db/admin-audit";
import { getEntryHistoryNames } from "@/app/.server/db/entry-history";
import { parsePositiveId } from "@/app/.server/http/request";
import { redirectPage, throwNotFound } from "@/app/.server/http/page-response";
import { runtimeContext } from "@/app/.server/router-context";
import { getWorkEditInfoHref } from "@/app/.server/work-overview-sidebar";
import { CREATOR_PUBLIC_EDIT_PERMISSIONS } from "@/lib/authz/creator-permissions";
import { CHARACTER_EDIT_PERMISSIONS, hasPermission } from "@/lib/authz/permissions";
import { AUDIT_TARGET_LABELS, auditRecord, entityAuditTargets } from "@/lib/entity-audit";
import { entryHistoryChanges, entryHistoryFieldLabel, entryHistoryRangeChanges, entryHistorySnapshots, entryHistorySummary, type EntryHistoryKind } from "@/lib/entry-history";
import { type LoaderFunctionArgs } from "react-router";

const entries = {
  work: { path: "games", sql: "SELECT COALESCE(chinese_title,original_title) AS name,original_title AS originalName,status,created_at AS createdAt FROM works WHERE id=?" },
  creator: { path: "creators", sql: "SELECT name,public_at AS publicAt,created_at AS createdAt FROM creators WHERE id=?" },
  character: { path: "characters", sql: "SELECT primary_name AS name,original_name AS originalName,created_at AS createdAt FROM characters WHERE id=?" },
};

const PAGE_SIZE = 20;

const AUDIT_BATCH_SIZE = 100;

export async function loader({ context, request, params }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const url = new URL(request.url);
  if (!params.kind || !Object.hasOwn(entries, params.kind)) throwNotFound();
  const kind = params.kind as EntryHistoryKind;
  const id = parsePositiveId(params.id!, "entry id");
  const nextPath = url.pathname + url.search;
  const user = kind === "work" ? await requireAccountUser(runtime, nextPath)
    : await requireAnyPagePermission(runtime, nextPath, kind === "creator" ? CREATOR_PUBLIC_EDIT_PERMISSIONS : CHARACTER_EDIT_PERMISSIONS);
  const entry = await runtime.db.prepare(entries[kind].sql).bind(id).first<{
    name: string; originalName?: string; createdAt: string; status?: string; publicAt?: string | null;
  }>();
  if (kind === "work" && !await getWorkEditInfoHref(runtime, id, user, entry?.status === "deleted")) redirectPage("/", request);
  if (kind === "creator" && !entry?.publicAt && !hasPermission(user, "creator.metadata.update_any")) throwNotFound();

  const oldParam = url.searchParams.get("oldid");
  const diffParam = url.searchParams.get("diff");
  const oldId = oldParam === null || oldParam === "creation" ? oldParam : parsePositiveId(oldParam, "revision id");
  const diff = diffParam === null || diffParam === "prev" || diffParam === "cur" ? diffParam : parsePositiveId(diffParam, "revision id");
  if (diff !== null && oldId === null) throwNotFound();

  const candidates = [];
  const targetId = String(id);
  let oldName: string | null | undefined;
  let recordedCreation: { createdAt: string; actorId: number | null; actorName: string | null } | undefined;
  let before: { createdAt: string; id: number } | undefined;
  while (true) {
    const batch = await searchAdminAuditLogs(runtime, {
      targetType: kind, targetId, before, pageSize: AUDIT_BATCH_SIZE,
    });
    if (!before && !entry && !batch.total) throwNotFound();
    for (const log of batch.items) {
      if (!entry && !oldName) {
        const target = entityAuditTargets(log.detail).find(item => item.type === kind && String(item.id) === targetId);
        if (target) oldName = preferredName(runtime.uiLocale, target.name, target.originalName ?? null) || null;
      }
      const detail = auditRecord(log.detail);
      const snapshots = detail && Object.hasOwn(detail, "before") && Object.hasOwn(detail, "after")
        ? entryHistorySnapshots(detail, kind, id) : null;
      const creation = (snapshots?.before === null && snapshots.after?.id === id)
        || (kind === "character" && log.eventType === "admin_character_create")
        || (kind === "work" && (log.eventType === "external_work_created"
          || (log.eventType === "archive_work_commit" && auditRecord(detail?.context)?.mode === "create")));
      const historicalName = auditRecord(detail?.actor)?.displayName;
      const actorName = typeof historicalName === "string" ? historicalName : log.actorName ?? (log.userId ? translate(runtime.uiLocale, "admin.nav.users") : null);
      if (creation && !snapshots?.after) {
        recordedCreation = { createdAt: log.createdAt, actorId: log.userId, actorName };
        continue;
      }
      if (!snapshots || (!snapshots.before && !snapshots.after)) continue;
      candidates.push({
        id: log.id, createdAt: log.createdAt, actorId: log.userId,
        actorName: actorName ?? (creation ? null : translate(runtime.uiLocale, "admin.audit.system")),
        snapshots, creation,
      });
    }
    const last = batch.items.at(-1);
    if (!last || batch.items.length >= batch.total) break;
    before = { createdAt: last.createdAt, id: last.id };
  }

  const names = await getEntryHistoryNames(runtime, user, candidates.map(item => item.snapshots));
  const revisions = candidates.flatMap((item, candidateIndex) => {
    const changes = entryHistoryChanges(item.snapshots.before, item.snapshots.after, kind, id, names);
    return changes.length || item.creation ? [{ ...item, changes, candidateIndex }] : [];
  });
  const creation = recordedCreation ?? (entry ? { createdAt: entry.createdAt, actorId: null, actorName: null } : null);
  const creationMarker = creation && !revisions.some(item => item.creation)
    ? { ...creation, id: "creation" as const, hasPrevious: false, summary: translate(runtime.uiLocale, "entryHistory.created") } : null;
  const earliest = revisions.at(-1);
  let selection = null;
  if (oldId !== null) {
    if (oldId === "creation" && (diff === null || diff === "prev")) throwNotFound();
    const olderIndex = oldId === "creation" ? revisions.length : revisions.findIndex(item => item.id === oldId);
    const newerIndex = diff === "cur" ? 0 : typeof diff === "number" ? revisions.findIndex(item => item.id === diff) : olderIndex;
    const older = oldId === "creation" ? creationMarker : revisions[olderIndex];
    const newer = revisions[newerIndex];
    if (!older || !newer) throwNotFound();
    if ((diff === "cur" || typeof diff === "number") && olderIndex <= newerIndex) {
      throw new Response(null, { status: 400 });
    }
    const previous = diff === "prev" ? revisions[olderIndex + 1] ?? creationMarker : null;
    if (diff === "prev" && !previous) throw new Response(null, { status: 400 });
    let fields;
    if (diff === null) fields = entryHistoryChanges(null, newer.snapshots.after, kind, id, names, runtime.uiLocale);
    else if (diff === "prev") fields = entryHistoryChanges(newer.snapshots.before, newer.snapshots.after, kind, id, names, runtime.uiLocale);
    else {
      // A hidden edit can replace an internal relation ID used by later snapshots.
      // With no creation snapshot, the earliest visible edit's before-state is the comparison base.
      const end = "candidateIndex" in older ? older.candidateIndex : earliest!.candidateIndex + 1;
      const edits = candidates.slice(newer.candidateIndex, end).reverse().map(item => item.snapshots);
      fields = entryHistoryRangeChanges(edits, kind, id, names, runtime.uiLocale);
    }
    selection = {
      oldId: (previous ?? older).id, newId: newer.id, snapshot: diff === null,
      oldDate: (previous ?? older).createdAt, newDate: newer.createdAt,
      fields: fields.map(change => ({ ...change, field: entryHistoryFieldLabel(change.field, runtime.uiLocale) })),
    };
  }
  const items = [
    ...revisions.map(({ snapshots: _snapshots, candidateIndex: _candidateIndex, changes, creation, ...item }) => ({
      ...item,
      hasPrevious: item.id !== earliest?.id || creationMarker !== null,
      summary: creation ? translate(runtime.uiLocale, "entryHistory.created") : entryHistorySummary(changes, runtime.uiLocale),
    })),
    ...(creationMarker ? [creationMarker] : []),
  ];
  const page = Math.min(parseAccountPage(url.searchParams.get("page") ?? undefined), Math.max(1, Math.ceil(items.length / PAGE_SIZE)));
  const offset = (page - 1) * PAGE_SIZE;
  return {
    locale: runtime.uiLocale,
    title: entry ? preferredName(runtime.uiLocale, entry.name, entry.originalName ?? null) : oldName ?? AUDIT_TARGET_LABELS[kind],
    entryHref: entry ? `/${entries[kind].path}/${id}` : null,
    basePath: `/history/${kind}/${id}`,
    total: items.length, page, pageSize: PAGE_SIZE,
    latestId: revisions[0]?.id, selection,
    items: items.filter((item, index) => (index >= offset && index < offset + PAGE_SIZE)
      || item.id === selection?.oldId || item.id === selection?.newId),
  };
}
