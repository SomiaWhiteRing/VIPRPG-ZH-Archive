import { useLoaderData, type MetaFunction } from "react-router";
import { PageHeader } from "@/app/components/ui/page-header";
import { Badge } from "@/app/components/ui/badge";
import { EmptyState } from "@/app/components/ui/empty-state";
import { Button, buttonVariants } from "@/app/components/ui/button";
import { Label } from "@/app/components/ui/label";
import { Input } from "@/app/components/ui/input";
import { SelectField } from "@/app/components/ui/select";
import { TableWrap } from "@/app/components/ui/table-wrap";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { useMessages, useNavigationLocale, useUiLocale } from "@/lib/i18n/react";
import { isMessageKey, translate } from "@/lib/i18n/core";
import { UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { formatDate } from "@/lib/format";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { Download } from "lucide-react";
import { base } from "./days.shared";
import type { loader } from "./days.server";

export const meta:MetaFunction<typeof loader>=({loaderData,error,location,matches})=>{
  const locale=loaderData?.locale ?? pageMetadataLocale(location.search,matches);
  return pageMetaDescriptors({title:[translate(locale,"windy.title"),translate(locale,"admin.characterIndex.console")]},error,locale);
};

export default function WindyDays() {
  const {day,build,today,week,previousWeek,nextWeek,builds,rows,count,events,page}=useLoaderData<typeof loader>();
  const t=useMessages(), locale=useUiLocale(), navLocale=useNavigationLocale();
  const query=new URLSearchParams({day});
  if(build) query.set("build",build);
  const forDay=(date:string)=>base+"?"+new URLSearchParams({...Object.fromEntries(query),day:date});
  return <main>
    <PageHeader compact title={t("windy.title")} />
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="admin-panel"><h2 className="admin-section-title">{t("windy.day.recent")}</h2>
        <nav aria-label={t("windy.day.recent")} className="admin-tabs grid">
          {week.map(r=><Link key={r.day} to={forDay(r.day)} aria-current={day===r.day?"page":undefined}>
            {r.day}{r.day===today ? ` (${t("windy.day.today")})` : ""} <span className="float-end tabular-nums">{r.n}</span>
            {r.releases.map(release=><span className="admin-cell-meta" key={release.id}>{t("windy.day.release",{version:release.version})}</span>)}</Link>)}
        </nav>
        <div className="mt-3 flex flex-wrap gap-3 border-t border-border pt-3 text-sm text-primary">
          <Link to={forDay(previousWeek)}>{t("windy.day.prevWeek")}</Link>
          {nextWeek<=today && <Link to={forDay(nextWeek)}>{t("windy.day.nextWeek")}</Link>}
          {day!==today && <Link to={forDay(today)}>{t("windy.day.today")}</Link>}
        </div>
      </aside>
      <section className="admin-panel grid min-w-0 gap-4">
        <form action={base} method="get" key={day+":"+build} className="flex flex-wrap items-end gap-3">
          {navLocale && <input type="hidden" name={UI_LOCALE_PARAM} value={navLocale}/>}
          <div className="grid gap-1"><Label htmlFor="windy-day">{t("windy.day.date")}</Label>
            <Input type="date" name="day" id="windy-day" defaultValue={day} required/></div>
          <div className="grid min-w-0 max-w-full gap-1"><Label htmlFor="windy-build">{t("windy.day.build")}</Label>
            <SelectField id="windy-build" name="build" defaultValue={build} options={[{value:"",label:t("windy.day.all")},...builds.map(b=>({value:b.id,label:b.id===b.version?b.version:`${b.version} (${b.id})`}))]}/></div>
          <Button type="submit">{t("admin.list.apply")}</Button>
        </form>
        <header className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div><h2 className="text-xl font-bold tabular-nums">{day}</h2>
          <p className="mt-1 text-sm text-muted">{t("windy.counts",{events,samples:count})}</p></div>
          {count>0 && <a className={buttonVariants({variant:"outline",size:"sm"})} href={base+"/export?"+query} download>
            <Download aria-hidden/>{t("windy.day.export")}</a>}
        </header>
        {count===0 ? <EmptyState variant="plain" title={t("windy.day.empty")}/> :
          <TableWrap compact minWidth={600} label={t("windy.report")}>
            <thead><tr><th>{t("windy.day.time")}</th><th>{t("windy.day.issue")}</th><th>{t("windy.day.build")}</th><th>{t("windy.events")}</th></tr></thead>
            <tbody>{rows.map(r=>{
              const key="windy.kind."+r.kind;
              const firstHere=r.first_day===day && r.first_build===(r.build_id || r.version);
              const detail=new URLSearchParams({kind:r.kind,sample:r.id,day});
              if(build) detail.set("build",build);
              return <tr key={r.id}><td className="text-sm tabular-nums">{formatDate(r.occurred_at ?? r.received_at,{locale})}
                {!r.occurred_at && <span className="admin-cell-meta">{t("windy.day.receipt")}</span>}</td>
                <td><Link className="admin-cell-title" to={base+"/detail?"+detail}>{r.issue_summary || (isMessageKey(key)?t(key):r.kind)}</Link>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <Badge variant={firstHere?"pending":"neutral"}>{t(firstHere?"windy.day.first":"windy.day.repeat")}</Badge>
                    {isMessageKey(key)?t(key):r.kind}</div></td>
                <td>{r.version}<code className="admin-cell-meta">{r.build_id}</code></td><td className="tabular-nums">{r.occurrences}</td></tr>;
            })}</tbody>
          </TableWrap>}
        <PaginationLinks page={page} pageSize={30} total={count} basePath={base} params={{day,build}} compact/>
      </section>
    </div></main>;
}
