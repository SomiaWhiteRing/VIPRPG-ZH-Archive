import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { useMessages } from "@/lib/i18n/react";
import { Form, useLoaderData, useLocation, useNavigation, type MetaFunction } from "react-router";
import { Button } from "@/app/components/ui/button";
import { Label } from "@/app/components/ui/label";
import { PageHeader } from "@/app/components/ui/page-header";
import { SelectField } from "@/app/components/ui/select";
import { Textarea } from "@/app/components/ui/textarea";
import { Timestamp } from "@/app/components/ui/timestamp";
import { MessageText } from "@/app/me/messages/thread";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.discussions.messageTitle"), translate(locale, "admin.characterIndex.console")] }, error, locale);
};

export default function MessageReportPage() {
  const t = useMessages();
  const { report, messages, emojis, nextCursor } = useLoaderData<typeof loader>();
  const location = useLocation();
  const busy = useNavigation().state !== "idle";
  return <main>
    <PageHeader compact title={t("admin.discussions.messageTitle")} actions={<Button asChild variant="outline"><Link to="/admin/discussions?view=reports">{t("creator.edit.return")}</Link></Button>} />
    <div className="space-y-2">
      <p>{report.reporterName} → {report.peerName}</p>
      <p>{report.reason}</p>
      {report.explanation ? <p className="whitespace-pre-wrap wrap-anywhere">{report.explanation}</p> : null}
      <Timestamp className="text-muted" value={report.createdAt} />
    </div>
    {nextCursor !== null ? <div className="text-center"><Button asChild variant="ghost" size="sm"><Link to={`${location.pathname}?before=${nextCursor}`}>{t("admin.discussions.older")}</Link></Button></div> : null}
    <ol className="grid gap-4 rounded-lg border border-border bg-card p-4" aria-label={t("admin.discussions.thread")}>
      {messages.map(message => <li key={message.id} className="min-w-0">
        <div className="mb-2 flex flex-wrap items-center gap-3 text-sm"><strong>{message.senderUserId === report.reporterId ? report.reporterName : report.peerName}</strong><Timestamp className="text-muted" value={message.createdAt} /></div>
        {message.image ? <a href={message.image.url} target="_blank" rel="noreferrer"><img src={message.image.url} width={message.image.width} height={message.image.height} alt={t("admin.discussions.messageImage")} loading="lazy" className="block h-auto max-h-72 w-auto max-w-full rounded-md object-contain" /></a>
          : <p className="whitespace-pre-wrap wrap-anywhere text-sm"><MessageText body={message.body} emojis={emojis} /></p>}
      </li>)}
    </ol>
    {report.status === "pending" ? <Form method="post" action={location.pathname + location.search} className="grid gap-3">
      <div><Label htmlFor="message-report-resolution">{t("admin.discussions.resolution")}</Label><SelectField id="message-report-resolution" name="resolution" defaultValue="resolved" options={[{ value: "resolved", label: t("admin.discussions.resolved") }, { value: "dismissed", label: t("admin.discussions.dismissed") }]} disabled={busy} /></div>
      <div><Label htmlFor="message-report-note">{t("admin.discussionTags.reason")}</Label><Textarea id="message-report-note" name="note" required maxLength={1000} disabled={busy} /></div>
      <div className="flex justify-end"><Button type="submit" disabled={busy}>{t("admin.discussions.confirm")}</Button></div>
    </Form> : <div><p>{report.status === "resolved" ? t("admin.discussions.resolved") : t("admin.discussions.dismissed")}</p><p className="whitespace-pre-wrap wrap-anywhere">{report.note}</p></div>}
  </main>;
}
