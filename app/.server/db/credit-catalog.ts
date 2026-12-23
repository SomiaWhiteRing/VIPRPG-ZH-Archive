import { getCurrentUser } from "../auth/current-user";
import type { AppRuntime } from "../runtime";
import { json } from "@/lib/http";
import { creditFilterKeys, readCreditFilters, type CreditFilters, type CreditOption, type CreditSubject } from "@/lib/work-credit-filters";
import type { CharacterWorkCredit } from "@/lib/dto/db/character-detail";
import type { CreatorWorkCredit } from "@/lib/dto/db/creator-library";
import { readPublicCharacter } from "./character-detail";
import { getPublicCreatorDetail } from "./creator-library";
import { catalogRevisionSql } from "./public-game-filter-index";
import { getCreditWorkFilters, staffJob } from "./work-credit-filters";
import { workCreditOrder } from "./work-credit-order";

type Credit = Pick<CharacterWorkCredit, "creditId" | "displayName" | "roleKey" | "spoilerLevel" | "notes">;
type Staff = Pick<CreatorWorkCredit, "displayName" | "roleKey" | "roleLabel" | "notes"> & { creator: number; job: string };

export async function creditCatalogResponse(runtime: AppRuntime, subject: CreditSubject, id: number) {
  const db = runtime.db;
  const member = !!await getCurrentUser(runtime);
  const source = member ? "member_works" : "public_works";
  const appearance = subject === "character";
  const scope = appearance ? "SELECT work_id FROM work_characters WHERE character_id=?" : "SELECT work_id FROM work_staff WHERE creator_id=?";
  const stampSql = `SELECT d.revision || '/' || t.revision AS stamp, (SELECT revision FROM (${catalogRevisionSql})) AS revision,
    ${member ? "0" : `EXISTS(SELECT 1 FROM member_works WHERE audience='members' AND id IN (${scope}))`} AS mixed
    FROM public_document_revision d,character_index_revision t WHERE d.id=1 AND t.id=1 AND EXISTS(
      SELECT 1 FROM ${appearance ? "characters" : "creators"} WHERE id=? ${appearance ? "" : "AND public_at IS NOT NULL"})`;
  const readGate = () => db.withSession("first-primary").prepare(stampSql)
    .bind(...(member ? [id] : [id, id]))
    .first<{ stamp: string; revision: string; mixed: number }>();
  const state = await readGate();
  if (!state) return new Response(null, { status: 404 });
  const { revision } = state;
  const filters: CreditFilters = state.mixed ? readCreditFilters(new URL(runtime.request.url).searchParams, subject) : {};
  const etag = `W/"credits-1/${subject}/${id}/${Number(member)}/${revision}/${state.stamp}/${encodeURIComponent(JSON.stringify(filters))}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" };
  if (runtime.request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });

  const entity = appearance ? await readPublicCharacter(runtime, id) : await getPublicCreatorDetail(runtime, id, false);
  if (!entity) return new Response(null, { status: 404 });
  const overall = "workCount" in entity ? entity.workCount : entity.workCreditCount;
  const { condition, facets } = await getCreditWorkFilters(db, subject, id, filters, overall, state.mixed ? undefined : source);
  const membership: Record<string, Record<string, number[]>> = {};
  if (!state.mixed) for (const key of creditFilterKeys[subject]) {
    const values: Record<string, number[]> = Object.create(null);
    facets[key] = (facets[key] ?? []).map(option => {
      const { workIds, ...label } = option as CreditOption & { workIds: string };
      values[option.value] = JSON.parse(workIds);
      return label;
    });
    membership[key] = values;
  }
  // Anonymous member positions carry no work identity. Sort both orders in SQLite before paging.
  const [orders, credits] = overall ? await db.batch([
    db.prepare(`SELECT CASE WHEN w.audience='public' OR ? THEN w.id END AS id,
      ROW_NUMBER() OVER (ORDER BY ${workCreditOrder.release}) AS releaseOrder
      FROM member_works w WHERE w.id IN (${scope}) ${condition.sql} ORDER BY ${workCreditOrder.upload}`)
      .bind(Number(member), id, ...condition.binds),
    appearance
      ? db.prepare(`SELECT wc.work_id AS workId,wc.id AS creditId,wc.display_name AS displayName,wc.role_key AS roleKey,
          wc.notes,wc.spoiler_level AS spoilerLevel FROM work_characters wc JOIN ${source} w ON w.id=wc.work_id
          WHERE wc.character_id=? ORDER BY wc.sort_order,wc.id`).bind(id)
      : db.prepare(`SELECT s.work_id AS workId,s.creator_id AS creator,s.display_name AS displayName,s.role_key AS roleKey,
          s.role_label AS roleLabel,CASE WHEN s.creator_id=? THEN s.notes END AS notes,${staffJob} AS job
          FROM work_staff s JOIN ${source} w ON w.id=s.work_id JOIN creators p ON p.id=s.creator_id
          WHERE p.public_at IS NOT NULL AND w.id IN (${scope}) ORDER BY s.sort_order,s.role_key`).bind(id,id),
  ]) : [];
  // The identity, facets and credit rows use separate reads. Only hand out a settled generation.
  const settled = await readGate();
  if (!settled || settled.stamp !== state.stamp || settled.revision !== revision)
    return new Response(null, { status: 409 });
  const payload = {
    entity, revision, member, mixed: !!state.mixed, membership, facets,
    orders: (orders?.results ?? []) as { id: number | null; releaseOrder: number }[],
    staff: appearance ? [] : (credits?.results ?? []) as (Staff & { workId: number })[],
    roles: appearance ? (credits?.results ?? []) as (Credit & { workId: number })[] : [],
  };
  return json(payload satisfies CreditCatalog, { headers });
}

export type CreditCatalog = {
  entity: NonNullable<Awaited<ReturnType<typeof readPublicCharacter>>> | NonNullable<Awaited<ReturnType<typeof getPublicCreatorDetail>>>;
  revision: string; member: boolean; mixed: boolean;
  membership: Record<string, Record<string, number[]>>; facets: import("@/lib/work-credit-filters").CreditFacets;
  orders: { id: number | null; releaseOrder: number }[];
  staff: (Staff & { workId: number })[]; roles: (Credit & { workId: number })[];
};
