import { data, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { runtimeContext } from "@/app/.server/router-context";
import { requireBootstrapAdmin, requireBootstrapAdminPage } from "@/app/.server/auth/authorize";
import { getWindyEvidence } from "@/app/.server/windy-reports";
import { base } from "./page.shared";

const noStore = {"Cache-Control": "private, no-store"};

type Group = {kind: string; occurrences: number; samples: number; first_seen: string; last_seen: string; fixed_build: number | null};

export type Sample = {id: string; version: string; received_at: string; occurrences: number; build_number: number};

export async function loader({request,context}: LoaderFunctionArgs) {
  const rt=context.get(runtimeContext);
  await requireBootstrapAdminPage(rt, base);
  const query=new URL(request.url).searchParams;
  const groups=(await rt.db.prepare("SELECT * FROM windy_error_groups ORDER BY last_seen DESC,kind").all<Group>()).results;
  const group=groups.find(g=>g.kind===query.get("kind")) ?? groups[0];
  const page=Math.max(0,Math.min(Math.ceil((group?.samples ?? 0)/30)-1,Number(query.get("page")) || 0));
  const samples=group ? (await rt.db.prepare("SELECT * FROM windy_error_reports WHERE kind=? ORDER BY received_at DESC,id DESC LIMIT 30 OFFSET ?")
    .bind(group.kind,Math.floor(page)*30).all<Sample>()).results : [];
  const sampleId=query.get("sample");
  const selected=sampleId && group ? await rt.db.prepare("SELECT * FROM windy_error_reports WHERE id=? AND kind=?")
    .bind(sampleId,group.kind).first<Sample>() : samples[0];
  if (sampleId && !selected) throw new Response(null,{status:404});
  const raw=selected ? await getWindyEvidence(rt,selected.id) : null;
  if (selected && !raw) throw new Response(null,{status:503});
  return data({groups,group,samples,selected,raw,page,locale:rt.uiLocale}, {headers:noStore});
}

export async function action({request,context}: ActionFunctionArgs) {
  const rt=context.get(runtimeContext);
  const auth=await requireBootstrapAdmin(rt,request);
  if ("response" in auth) return auth.response;
  const form=await request.formData();
  const build=Number(form.get("build"));
  if (!Number.isSafeInteger(build) || build<=0) throw new Response(null,{status:400});
  await rt.db.prepare("UPDATE windy_error_groups SET fixed_build=? WHERE kind=?").bind(build,String(form.get("kind"))).run();
  return null;
}
