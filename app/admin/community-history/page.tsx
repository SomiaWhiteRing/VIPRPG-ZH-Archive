import { useLoaderData, type MetaFunction } from "react-router";
import { AdminListMeta } from "@/app/admin/admin-list-controls";
import { CommentImages } from "@/app/components/comments/images";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { Button } from "@/app/components/ui/button";
import { EmptyState } from "@/app/components/ui/empty-state";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { PageHeader } from "@/app/components/ui/page-header";
import { SelectField } from "@/app/components/ui/select";
import { Timestamp } from "@/app/components/ui/timestamp";
import { commentTargetHref } from "@/lib/comment-target";
import { communityHistoryHref } from "@/lib/community-history";
import { translate } from "@/lib/i18n/core";
import { UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { useMessages, useNavigationLocale } from "@/lib/i18n/react";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({
    title: [translate(locale, "admin.communityHistory.title"), translate(locale, "admin.characterIndex.console")],
    page: loaderData?.page,
  }, error, locale);
};

const path = "/admin/community-history";
const actions = {
  edit: "core.action.edit", delete: "timeline.action.delete",
  hide: "admin.discussionTags.hide", restore: "admin.discussions.restore",
} as const;

export default function CommunityHistory() {
  const t = useMessages();
  const locale = useNavigationLocale();
  const { items, images, page, pageSize, total, query, source, action, exact, sources, canReviewComments } = useLoaderData<typeof loader>();
  const pictures = new Map(images.map(image => [image.id, image]));
  const params = { q: query, source, action, kind: exact?.kind, id: exact?.id.toString() };
  const all = { value: "", label: t("admin.discussionTags.all") };
  const canFilterActions = canReviewComments && (!exact || exact.kind === "comment");
  const sourceLabel = (value: typeof sources[number]) => value === "timeline_status" || value === "timeline_reply"
    ? t(`admin.audit.target.${value}`) : t(`admin.communityHistory.${value}`);

  return <main>
    <PageHeader compact title={t("admin.communityHistory.title")} />
    {exact ? <div className="flex flex-wrap items-baseline gap-3 text-sm">
      <strong>{t(`admin.audit.target.${exact.kind}`)} #{exact.id}</strong>
      <Link to={path} className="text-primary hover:underline">{t("admin.communityHistory.all")}</Link>
    </div> : null}
    <form key={JSON.stringify(params)} action={path} className="admin-filter-row">
      {locale && <input type="hidden" name={UI_LOCALE_PARAM} value={locale} />}
      {exact && <><input type="hidden" name="kind" value={exact.kind} /><input type="hidden" name="id" value={exact.id} /></>}
      <div className="admin-field admin-field-search">
        <Label htmlFor="community-query">{t("admin.communityHistory.query")}</Label>
        <Input id="community-query" name="q" defaultValue={query} maxLength={200} />
      </div>
      {!exact && <div className="admin-field">
        <Label htmlFor="community-source">{t("admin.discussions.target")}</Label>
        <SelectField id="community-source" name="source" defaultValue={source} placeholder={all.label}
          options={[all, ...sources.map(value => ({ value, label: sourceLabel(value) }))]} />
      </div>}
      {canFilterActions && <div className="admin-field">
        <Label htmlFor="community-action">{t("admin.audit.action")}</Label>
        <SelectField id="community-action" name="action" defaultValue={action} placeholder={all.label}
          options={[all, ...Object.entries(actions).map(([value, label]) => ({ value, label: t(label) }))]} />
      </div>}
      <Button type="submit">{t("admin.list.search")}</Button>
    </form>
    <AdminListMeta total={total} noun={t("admin.discussions.record")} pageSize={pageSize} />
    {items.length ? <ol className="m-0 grid min-w-0 list-none divide-y divide-border border-y border-border p-0">
      {items.map(row => {
        const versions = row.after ? [
          { label: t("forum.history.beforeEdit"), ...row.before }, { label: t("forum.history.after"), ...row.after },
        ] : [{ label: t(row.operation === "delete" ? "forum.history.beforeDelete" : "editor.body"), ...row.before }];
        return <li key={row.logId} className="grid min-w-0 gap-4 py-4 md:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start gap-1 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <strong>{t(actions[row.operation])}</strong>
              <Timestamp value={row.at} className="text-xs text-muted" />
            </div>
            <p className="flex flex-wrap gap-x-2">
              <span>{sourceLabel(row.source)}</span>
              {row.rootId && <span>{t("comment.reply")}</span>}
              <span className="font-mono">#{row.id}</span>
            </p>
            {row.source !== "timeline_status" && row.source !== "timeline_reply" ? (
              <Link className="text-primary hover:underline" to={`${commentTargetHref({ kind: row.source, id: row.sourceId })}#comment-${row.id}`}>
                {row.subject}
              </Link>
            ) : row.kind === "timeline_reply" ? (
              <span>{t("admin.audit.target.timeline_status")} #{row.sourceId}</span>
            ) : null}
            {row.rootId && <p className="flex flex-wrap gap-x-2 text-xs text-muted">
              <span>{t("admin.communityHistory.parent")} #{row.rootId}</span>
              {row.replyTo && row.replyTo !== row.rootId ? <span>{t("comment.reply")} #{row.replyTo}</span> : null}
            </p>}
            <span>{t("forum.history.author", { name: row.author })}</span>
            <span className="text-xs text-muted">{t("forum.history.published")}<Timestamp value={row.published} /></span>
            <span className="flex flex-wrap gap-x-2 text-xs text-muted"><span>{t("admin.audit.actor")}</span><span>{row.actor}</span></span>
            {!exact && <Link className="mt-1 w-fit text-primary hover:underline" to={communityHistoryHref(row.kind, row.id)}>
              {t("admin.communityHistory.only")}
            </Link>}
          </div>
          <div className={row.after ? "grid min-w-0 gap-3 lg:grid-cols-2" : "min-w-0"}>
            {versions.map(version => {
              const ready = version.images.flatMap(id => pictures.get(id) ?? []);
              return <section key={version.label} className="min-w-0">
                <h3 className="mb-1 text-xs text-muted">{version.label}</h3>
                <div className="max-h-96 overflow-auto rounded-md border border-border p-3 text-sm">
                  {version.body ? <p className="whitespace-pre-wrap wrap-anywhere">{version.body}</p> : null}
                  <CommentImages images={ready} />
                  {ready.length < version.images.length ? <p className="text-xs text-muted">{t("forum.imagesRemoved")}</p> : null}
                </div>
              </section>;
            })}
          </div>
        </li>;
      })}
    </ol> : <EmptyState title={t("admin.discussions.empty")} />}
    <PaginationLinks basePath={path} page={page} pageSize={pageSize} total={total} params={params} />
  </main>;
}
