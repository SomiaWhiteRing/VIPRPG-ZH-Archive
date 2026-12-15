import { useMessages } from "@/lib/i18n/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/components/ui/button";
import { Timestamp } from "@/app/components/ui/timestamp";
import type { ForumHistory, ForumHistorySnapshot, ForumImage, ForumTarget } from "@/lib/forum";
import { forumHref } from "@/lib/forum";
import { ForumImages } from "./images";
import { ForumModal, forumRequest } from "./shared";

function HistoryVersion({ label, version, other, images }: {
  label: string;
  version: ForumHistorySnapshot;
  other?: ForumHistorySnapshot | null;
  images: Map<string, ForumImage>;
}) {
  const t = useMessages();
  const titleChanged = version.title !== other?.title;
  const tagsChanged = JSON.stringify(version.tags) !== JSON.stringify(other?.tags);
  const bodyChanged = version.body !== other?.body || JSON.stringify(version.images) !== JSON.stringify(other?.images);
  const attachments = (version.images ?? []).flatMap(({ id, offset }) => {
    const image = images.get(id);
    return image ? [{ ...image, offset }] : [];
  });
  return <section className="grid min-w-0 gap-2 text-sm">
    <h4 className="font-semibold">{label}</h4>
    {titleChanged && version.title !== undefined ? (
      <p className="font-bold wrap-anywhere">{version.title || t("entryHistory.blank")}</p>
    ) : null}
    {tagsChanged && (other || version.tags?.length) ? (
      <p className="flex flex-wrap gap-x-2 text-xs">
        <span className="text-muted">{t("forum.tags.label")}</span>
        {version.tags?.length ? version.tags.map(tag => <span key={tag.name}>{tag.name}</span>) : t("entryHistory.blank")}
      </p>
    ) : null}
    {bodyChanged || (!titleChanged && !tagsChanged) ? (
      <div className="whitespace-pre-wrap wrap-anywhere rounded border border-border p-2">
        {attachments.length ? (
          <ForumImages body={version.body} images={attachments} interactiveElements={false} />
        ) : version.body || (!version.images?.length ? t("entryHistory.blank") : null)}
        {attachments.length < (version.images?.length ?? 0) ? (
          <p className="text-xs text-muted">{t("forum.imagesRemoved")}</p>
        ) : null}
      </div>
    ) : null}
  </section>;
}

export function ForumHistoryDialog({ target, entryId, onClose }: { target: ForumTarget; entryId?: number; onClose: () => void }) {
  const t = useMessages();
  return <ForumModal open onOpenChange={(open) => { if (!open) onClose(); }} title={t("forum.history.title")}
    description={`${t(`admin.discussions.${target.kind}`)} #${target.id}`}>
    <div className="max-h-[calc(90dvh-7rem)] overflow-y-auto overscroll-contain">
      <ForumHistoryContent target={target} entryId={entryId} showContent />
    </div>
  </ForumModal>;
}

export function ForumHistoryContent({ target, entryId, showContent = false }: { target: ForumTarget; entryId?: number; showContent?: boolean }) {
  const t = useMessages();
  const [page, setPage] = useState<number | null>(null);
  const selected = useRef<HTMLElement>(null);
  const [state, setState] = useState<{ page: number | null; history?: ForumHistory; error?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void forumRequest<{ history: ForumHistory }>(forumHref("/api/discussions", {
      op: "history", kind: target.kind, id: target.id, page, entry: page === null ? entryId ?? null : null,
    }), undefined, controller.signal)
      .then(({ history }) => { if (!controller.signal.aborted) setState({ page, history }); })
      .catch((error: unknown) => { if (!controller.signal.aborted) setState({ page, error: error instanceof Error ? error.message : t("admin.discussions.readFailed") }); });
    return () => controller.abort();
  }, [target.kind, target.id, entryId, page, t]);
  const history = state?.page === page ? state.history : undefined;
  const error = state?.page === page ? state.error : undefined;
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "start" });
  }, [history]);
  if (error) return <p role="alert" className="text-sm text-danger">{error}</p>;
  if (!history) return <p role="status" className="text-sm text-muted">{t("forum.history.loading")}</p>;
  const images = new Map(history.images.map(image => [image.id, image]));
  return <div className="grid min-w-0 gap-4">
    {showContent && history.current ? <section className="grid min-w-0 gap-2 text-sm">
      <strong>{history.current.title || t("admin.discussions.current")}</strong>
      <p className="flex flex-wrap gap-x-2 text-xs text-muted">
        <span>{history.current.authorName}</span><Timestamp value={history.current.createdAt} />
      </p>
      <ForumImages body={history.current.body} images={history.current.images} interactiveElements={false} />
    </section> : null}
    {!history.total ? <p className="text-sm text-muted">{t("forum.history.empty")}</p> : null}
    {history.items.map((entry, index) => (
      <article key={entry.id}
        ref={(page === null ? entry.id === entryId : index === 0) ? selected : null}
        aria-current={entry.id === entryId ? "true" : undefined}
        className="grid min-w-0 scroll-mt-2 gap-3 border-b border-border pb-4 aria-current:border-l-2 aria-current:border-primary aria-current:pl-3">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <strong>{entry.operation === "delete" ? t("timeline.action.delete") : t("core.action.edit")}</strong>
          <span>{entry.actor.name}</span>
          <Timestamp value={entry.createdAt} />
        </p>
        {entry.before?.authorName ? <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <span>{t("forum.history.author", { name: entry.before.authorName })}</span>
          {entry.before.createdAt ? <span>{t("forum.history.published")}<Timestamp value={entry.before.createdAt} /></span> : null}
        </p> : null}
        {entry.operation === "delete" ? (
          showContent && entry.before && <HistoryVersion label={t("forum.history.beforeDelete")} version={entry.before} images={images} />
        ) : <>
          {entry.before && <HistoryVersion label={t("forum.history.beforeEdit")} version={entry.before} other={entry.after} images={images} />}
          {entry.after && <HistoryVersion label={t("forum.history.after")} version={entry.after} other={entry.before} images={images} />}
        </>}
        <details>
          <summary className="cursor-pointer text-xs text-muted">{t("admin.auditDaily.original")}</summary>
          <pre className="whitespace-pre-wrap wrap-anywhere text-xs">{JSON.stringify({ before: entry.before, after: entry.after }, null, 2)}</pre>
        </details>
      </article>
    ))}
    {history.total > history.pageSize ? <nav aria-label={t("forum.history.pages")} className="flex items-center justify-between gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={history.page <= 1} onClick={() => setPage(history.page - 1)}>{t("pagination.previous")}</Button>
      <span className="text-xs text-muted">{t("forum.history.page", { page: history.page, total: Math.ceil(history.total / history.pageSize) })}</span>
      <Button type="button" size="sm" variant="ghost" disabled={history.page * history.pageSize >= history.total} onClick={() => setPage(history.page + 1)}>{t("pagination.next")}</Button>
    </nav> : null}
  </div>;
}
