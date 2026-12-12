import { useLoaderData, useLocation, type MetaFunction } from "react-router";
import { AdminListMeta } from "@/app/admin/admin-list-controls";
import { PaginationLinks } from "@/app/components/library/pagination-links";
import { Button, buttonVariants } from "@/app/components/ui/button";
import { EmptyState } from "@/app/components/ui/empty-state";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import { PageHeader } from "@/app/components/ui/page-header";
import { SelectField } from "@/app/components/ui/select";
import { TableWrap } from "@/app/components/ui/table-wrap";
import { formatExactTimestamp } from "@/lib/format";
import { pageMetaDescriptors, pageMetadataLocale } from "@/lib/ui/page-metadata";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { translate } from "@/lib/i18n/core";
import { UI_LOCALE_PARAM, withoutUiLocale } from "@/lib/i18n/locale";
import { useMessages, useNavigationLocale } from "@/lib/i18n/react";
import { END_REASONS, MATCHES_PATH, endReasonLabel } from "./labels";
import { PAGE_SIZE } from "./page.shared";
import type { loader } from "./page.server";

export const meta: MetaFunction<typeof loader> = ({ loaderData, error, location, matches }) => {
  const locale = loaderData?.locale ?? pageMetadataLocale(location.search, matches);
  return pageMetaDescriptors({ title: [translate(locale, "admin.netplay.matches"), translate(locale, "admin.characterIndex.console")], page: loaderData?.page }, error, locale);
};

export default function AdminNetplayMatchesPage() {
  const t = useMessages();
  const navigationLocale = useNavigationLocale();
  const { player, from, to, reason, matches, total, page } = useLoaderData<typeof loader>();
  const { search } = useLocation();
  return (
    <main>
      <PageHeader compact title={t("admin.netplay.matches")} actions={
        <Link className={buttonVariants({ variant: "outline" })} to="/admin/netplay-spaces">{t("admin.netplay.back")}</Link>
      } />
      <form key={withoutUiLocale(search).toString()} action={MATCHES_PATH} className="admin-filters" aria-label={t("admin.netplay.filters")} method="get">
        {navigationLocale ? <input type="hidden" name={UI_LOCALE_PARAM} value={navigationLocale} /> : null}
        <div className="admin-filter-row">
          <Label className="admin-field admin-field-search">
            {t("admin.netplay.player")}
            <Input type="search" name="q" defaultValue={player} maxLength={80} placeholder={t("admin.netplay.playerHint")} />
          </Label>
          <Label className="admin-field">
            {t("admin.netplay.from")}
            <Input type="datetime-local" name="from" defaultValue={from} max={to || undefined} />
          </Label>
          <Label className="admin-field">
            {t("admin.netplay.to")}
            <Input type="datetime-local" name="to" defaultValue={to} min={from || undefined} />
          </Label>
          <Label className="admin-field">
            {t("admin.netplay.reason")}
            <SelectField aria-label={t("admin.netplay.reason")} name="reason" defaultValue={reason || "all"}
              options={[{ value: "all", label: t("admin.netplay.allReasons") }, ...Object.entries(END_REASONS).map(([value, key]) => ({ value, label: t(key) }))]} />
          </Label>
          <div className="admin-filter-actions">
            <Button type="submit">{t("admin.list.apply")}</Button>
            {player || from || to || reason ? <Link className={buttonVariants({ variant: "ghost" })} to={MATCHES_PATH}>{t("admin.list.clear")}</Link> : null}
          </div>
        </div>
      </form>
      <AdminListMeta total={total} noun={t("admin.netplay.match")} pageSize={PAGE_SIZE} />
      {matches.length ? (
        <TableWrap compact label={t("admin.netplay.matches")} minWidth={660}>
          <thead><tr><th scope="col">{t("admin.netplay.match")}</th><th scope="col">{t("admin.netplay.player")}</th><th scope="col">{t("admin.netplay.started")}</th><th scope="col">{t("admin.netplay.reason")}</th></tr></thead>
          <tbody>
            {matches.map(match => (
              <tr key={match.id}>
                <td>
                  <Link className="admin-cell-title" to={`${MATCHES_PATH}/${match.id}${search}`}>
                    {t("admin.netplay.room", { id: match.room.roomId })}
                  </Link>
                  <span className="admin-cell-meta font-mono">{match.id.slice(0, 8)}</span>
                </td>
                <td>{match.seats.map(seat => seat.display_name).join(" / ")}</td>
                <td className="whitespace-nowrap tabular-nums">{formatExactTimestamp(new Date(match.startedAt).toISOString())}</td>
                <td>{[...new Set(match.seats.map(seat => endReasonLabel(seat.end_reason, t)))].join(" / ")}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      ) : <EmptyState title={t("admin.netplay.empty")} />}
      <PaginationLinks basePath={MATCHES_PATH} page={page} pageSize={PAGE_SIZE} total={total}
        params={{ q: player || undefined, from: from || undefined, to: to || undefined, reason: reason || undefined }} />
    </main>
  );
}
