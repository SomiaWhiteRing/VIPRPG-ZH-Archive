import { data, redirect, type LoaderFunctionArgs } from "react-router";
import { runtimeContext } from "@/app/.server/router-context";
import { requireBootstrapAdminPage } from "@/app/.server/auth/authorize";
import { dayFilter, dayRows, indexLegacyReports, type DaySample } from "@/app/.server/windy-days";
import { formatDateKey } from "@/lib/format";
import { base } from "./days.shared";

export async function loader({request,context}:LoaderFunctionArgs) {
  const rt=context.get(runtimeContext);
  await requireBootstrapAdminPage(rt,base);
  const url=new URL(request.url);
  if (url.searchParams.has("kind")) return redirect(base+"/detail"+url.search);
  const {day,build}=dayFilter(url);
  while (await indexLegacyReports(rt)===30) { /* Finish indexing older evidence. */ }
  const today=formatDateKey(new Date());
  const date=new Date(day+"T00:00:00Z");
  const monday=date.getTime()-((date.getUTCDay()+6)%7)*86_400_000;
  const weekDate=(offset:number)=>new Date(monday+offset*86_400_000).toISOString().slice(0,10);
  const weekTotals=await rt.db.prepare("SELECT report_day AS day,sum(occurrences) AS n FROM windy_error_reports WHERE report_day BETWEEN ? AND ? AND (?='' OR coalesce(nullif(build_id,''),version)=?) GROUP BY report_day")
    .bind(weekDate(0),weekDate(6),build,build).all<{day:string;n:number}>();
  const counts=new Map(weekTotals.results.map(row=>[row.day,row.n]));
  const releases=await rt.db.prepare(`SELECT DISTINCT a.application_build_id AS id,r.version_label AS version,date(r.published_at,'+8 hours') AS day
    FROM tool_artifacts a JOIN tool_releases r ON r.id=a.release_id JOIN resources s ON s.id=r.resource_id
    WHERE s.slug='windy-translator' AND a.target='windows-x64' AND a.application_build_id IS NOT NULL
      AND r.published_at IS NOT NULL ORDER BY r.published_at DESC`).all<{id:string;version:string;day:string}>();
  const week=Array.from({length:7},(_,i)=>weekDate(i)).filter(d=>d<=today || d===day).map(day=>({
    day,n:counts.get(day) ?? 0,releases:releases.results.filter(r=>r.day===day && (!build || r.id===build))
  }));
  const observed=await rt.db.prepare("SELECT coalesce(nullif(build_id,''),version) AS id, max(version) AS version FROM windy_error_reports GROUP BY coalesce(nullif(build_id,''),version) ORDER BY max(report_day) DESC")
    .all<{id:string;version:string}>();
  const builds=new Map(observed.results.map(r=>[r.id,r.version]));
  for (const release of releases.results) builds.set(release.id,release.version);
  const totals=await rt.db.prepare("SELECT count(*) AS samples,coalesce(sum(occurrences),0) AS events FROM windy_error_reports WHERE report_day=? AND (?='' OR coalesce(nullif(build_id,''),version)=?)").bind(day,build,build).first<{samples:number;events:number}>();
  const count=totals?.samples ?? 0;
  const page=Math.max(1,Math.min(Math.ceil(count/30),Math.trunc(Number(url.searchParams.get("page"))) || 1));
  const rows=await rt.db.prepare(dayRows+" ORDER BY coalesce(r.occurred_at,replace(r.received_at,' ','T')) DESC,r.id DESC LIMIT 30 OFFSET ?").bind(day,build,build,(page-1)*30).all<DaySample>();
  return data({day,build,today,week,previousWeek:weekDate(-7),nextWeek:weekDate(7),builds:Array.from(builds,([id,version])=>({id,version})),
    count,events:totals?.events ?? 0,page,rows:rows.results,locale:rt.uiLocale},{headers:{"Cache-Control":"private, no-store"}});
}
