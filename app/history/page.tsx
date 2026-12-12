import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { useMessages, useNavigationLocale } from "@/lib/i18n/react";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { BackLink } from "@/app/components/ui/back-link";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import { type EntryHistoryValue } from "@/lib/entry-history";
import { formatExactTimestamp } from "@/lib/format";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { Form, useLoaderData, type MetaFunction } from "react-router";
import { useState } from "react";
import type { loader } from "./page.server";

const PORTRAIT_ROWS = ["top-0", "-top-[48px]", "-top-[96px]", "-top-[144px]"];

const PORTRAIT_COLUMNS = ["left-0", "-left-[48px]", "-left-[96px]", "-left-[144px]"];

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return [
    ...pageMetaDescriptors({
      title: [loaderData?.title ?? translate(locale, "entryHistory.entry"), translate(locale, "work.sidebar.history")],
      page: loaderData?.page,
    }, error, locale),
    { name: "robots", content: "noindex" },
  ];
};

export default function EntryHistoryPage() {
  const t = useMessages();
  const navigationLocale = useNavigationLocale();
  const history = useLoaderData<typeof loader>();
  const revisions = history.items;
  const selection = history.selection;
  const olderEditor = history.items.find(entry => entry.id === selection?.oldId);
  const newerEditor = history.items.find(entry => entry.id === selection?.newId);
  const selectedOlderIndex = revisions.findIndex(entry => entry.id === selection?.oldId);
  const selectedNewerIndex = revisions.findIndex(entry => entry.id === selection?.newId);
  const defaults = selection && !selection.snapshot
    ? { olderIndex: selectedOlderIndex, newerIndex: selectedNewerIndex }
    : { olderIndex: revisions.length > 1 ? 1 : -1, newerIndex: revisions[0]?.id !== "creation" && revisions.length ? 0 : -1 };
  const [picked, setPicked] = useState({ source: history, ...defaults });
  const choice = picked.source === history ? picked : { source: history, ...defaults };
  function revisionHref(id: number | "creation", diff?: number | "prev" | "cur") {
    const params = new URLSearchParams({ oldid: String(id) });
    if (diff !== undefined) params.set("diff", String(diff));
    if (history.page > 1) params.set("page", String(history.page));
    return `${history.basePath}?${params}`;
  }
  return <PageContainer>
    {history.entryHref ? <BackLink className="mb-4" href={history.entryHref} label={t("entryHistory.back")} variant="text" /> : null}
    <PageHeader compact title={t("work.sidebar.history")} subtitle={history.title} />
    {selection ? <section className="mt-5 min-w-0" aria-label={selection.snapshot ? t("entryHistory.snapshot") : t("entryHistory.diff")}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{selection.snapshot ? t("entryHistory.snapshot") : t("entryHistory.diff")}</h2>
      </div>
      <div className={selection.snapshot ? "border-b border-border py-2 text-sm" : "grid grid-cols-2 gap-3 border-b border-border py-2 text-sm"}>
        {!selection.snapshot && <p className="flex flex-wrap items-baseline gap-x-2">
          <span>{selection.oldDate ? formatExactTimestamp(selection.oldDate) : t("entryHistory.earlier")}</span><HistoryEditor entry={olderEditor} />
        </p>}
        <p className="flex flex-wrap items-baseline gap-x-2"><span>{formatExactTimestamp(selection.newDate)}</span><HistoryEditor entry={newerEditor} /></p>
      </div>
      {selection.fields.length ? selection.fields.map((change, index) => <div key={index} className="min-w-0 border-b border-border py-3">
        <h3 className="mb-2 text-sm font-semibold wrap-anywhere">{change.field}</h3>
        <div className={selection.snapshot ? "min-w-0" : "grid min-w-0 gap-3 md:grid-cols-2"}>
          {!selection.snapshot && <div className="min-w-0 border-l-4 border-destructive/50 bg-destructive/5 p-3 text-sm">
            <HistoryValues field={change.field} values={change.before} />
          </div>}
          <div className="min-w-0 border-l-4 border-primary/50 bg-primary/5 p-3 text-sm">
            <HistoryValues field={change.field} values={change.after} />
          </div>
        </div>
      </div>) : <EmptyState title={t("entryHistory.noDiff")} variant="plain" />}
    </section> : null}
    {history.items.length ? <Form method="get" className="mt-5" aria-label={t("entryHistory.compare")}>
      {navigationLocale ? <input type="hidden" name={UI_LOCALE_PARAM} value={navigationLocale} /> : null}
      {history.page > 1 && <input type="hidden" name="page" value={history.page} />}
      {history.latestId !== undefined && <>
        <Button type="submit" variant="outline" disabled={choice.newerIndex < 0 || choice.olderIndex <= choice.newerIndex}>{t("entryHistory.selected")}</Button>
        <div className="mt-3 flex gap-2 text-xs text-muted" aria-hidden><span className="w-8 text-center">{t("entryHistory.older")}</span><span className="w-8 text-center">{t("entryHistory.newer")}</span></div>
      </>}
      <ol className="mt-1 min-w-0 border-y border-border py-1">
        {revisions.map((entry, index) => {
          return <li key={entry.id} className="flex min-w-0 items-start gap-2 py-1 text-sm">
          {history.latestId !== undefined && <div className="flex shrink-0 gap-2">
            <Label className="flex size-8 items-center justify-center">
              <Input type="radio" name="oldid" value={entry.id} required disabled={index <= choice.newerIndex}
                checked={index >= 0 && index === choice.olderIndex}
                onChange={() => setPicked({ ...choice, olderIndex: index })}
                aria-label={t("entryHistory.olderAt", { date: formatExactTimestamp(entry.createdAt) })} className="size-4 shrink-0 accent-primary p-0 shadow-none" />
            </Label>
            <Label className="flex size-8 items-center justify-center">
              <Input type="radio" name="diff" value={entry.id} required disabled={entry.id === "creation" || (choice.olderIndex >= 0 && index >= choice.olderIndex)}
                checked={index >= 0 && index === choice.newerIndex}
                onChange={() => setPicked({ ...choice, newerIndex: index })}
                aria-label={t("entryHistory.newerAt", { date: formatExactTimestamp(entry.createdAt) })} className="size-4 shrink-0 accent-primary p-0 shadow-none" />
            </Label>
          </div>}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 py-1">
            {history.latestId !== undefined && <span className="whitespace-nowrap text-primary">(
              {entry.id !== history.latestId ? <Link to={revisionHref(entry.id, "cur")} className="hover:underline">{t("entryHistory.current")}</Link> : <span className="text-muted">{t("entryHistory.current")}</span>}
              {" | "}{entry.hasPrevious ? <Link to={revisionHref(entry.id, "prev")} className="hover:underline">{t("entryHistory.previous")}</Link> : <span className="text-muted">{t("entryHistory.previous")}</span>}
            )</span>}
            {entry.id === "creation" ? <span className="font-mono tabular-nums">{formatExactTimestamp(entry.createdAt)}</span>
              : <Link to={revisionHref(entry.id)} className="font-mono tabular-nums text-primary hover:underline">{formatExactTimestamp(entry.createdAt)}</Link>}
            <HistoryEditor entry={entry} />
            <span className="min-w-0 wrap-anywhere text-muted">{t("entryHistory.summary", { text: entry.summary })}</span>
          </div>
        </li>; })}
      </ol>
    </Form> : <EmptyState title={t("entryHistory.empty")} />}
    <PaginationLinks basePath={history.basePath} page={history.page} pageSize={history.pageSize} total={history.total} />
  </PageContainer>;
}

function HistoryValues({ field, values }: { field: string; values: EntryHistoryValue[] }) {
  const t = useMessages();
  if (!values.length) return <span className="text-muted">{t("entryHistory.blank")}</span>;
  return <div className="flex flex-wrap gap-x-4 gap-y-3">
    {values.map(({ text, image, cell }, index) => <div key={index} className={text ? "flex min-w-0 basis-full items-start gap-2" : "min-w-0 max-w-full"}>
      {image && (cell ? (
        <span className="relative size-[48px] shrink-0 overflow-clip rounded [image-rendering:pixelated]">
          <img alt={field} src={image} loading="lazy"
            className={`absolute max-w-none ${PORTRAIT_ROWS[cell.row]} ${PORTRAIT_COLUMNS[cell.column]}`} />
        </span>
      ) : <img alt={field} src={image} loading="lazy" className="max-h-36 max-w-full rounded object-contain" />)}
      {text ? <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{text}</span> : null}
    </div>)}
  </div>;
}

function HistoryEditor({ entry }: { entry?: { actorId: number | null; actorName: string | null } }) {
  if (!entry?.actorName) return null;
  return entry.actorId ? <Link to={`/users/${entry.actorId}`} className="text-primary hover:underline">{entry.actorName}</Link> : <span>{entry.actorName}</span>;
}
