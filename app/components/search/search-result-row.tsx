import { namePair } from "@/lib/i18n/content-names";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { Badge } from "@/app/components/ui/badge";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { WorkThumbnail } from "@/app/components/work/work-thumbnail";
import { WorkPopularityStats } from "@/app/components/work/work-popularity-stats";
import { Highlight } from "@/app/discussions/shared";
import type { GameSearchItem } from "@/lib/dto/db/game-library";
import { engineShortLabel, languageLabel } from "@/lib/labels";
import { UserRound } from "lucide-react";

export function SearchResultRow({ work, query }: { work: GameSearchItem; query: string }) {
  const t = useMessages();
  const locale = useUiLocale();
  const { primary: title, secondary } = namePair(locale, work.chineseTitle, work.originalTitle);
  const { authors, character } = work;
  const href = `/games/${work.id}`;
  return (
    <article className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 py-5 first:pt-0 sm:grid-cols-[10rem_minmax(0,1fr)] sm:grid-rows-[auto_1fr] sm:gap-x-5 lg:grid-cols-[12rem_minmax(0,1fr)]">
      <Link
        aria-label={t("work.open", { title })}
        className="group block aspect-4/3 w-full overflow-hidden rounded-md border border-border bg-muted/10 focus-visible:ring-2 focus-visible:ring-primary sm:row-span-2"
        to={href}
      >
        <WorkThumbnail
          blobSha256={work.coverBlobSha256}
          width={192}
          height={144}
          imageClassName="h-full w-full object-cover motion-safe:transition-transform motion-safe:group-hover:scale-[1.03]"
          fallback={t("work.noCover")}
          fallbackClassName="flex h-full items-center justify-center px-1 text-center text-xs text-muted"
        />
      </Link>
      <div className="min-w-0 wrap-anywhere">
        <h2 className="m-0 text-base font-bold leading-snug sm:text-lg">
          <Link className="line-clamp-2 hover:text-primary hover:underline hover:underline-offset-3" to={href}>
            <Highlight text={title} query={query} />
          </Link>
        </h2>
        {secondary ? (
          <p className="mt-0.5 line-clamp-1 text-[13px] text-muted">
            <Highlight text={secondary} query={query} />
          </p>
        ) : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {authors && <span className="max-w-full truncate font-medium text-foreground">{authors}</span>}
          {work.originalReleaseDate && <span className="tabular-nums">{work.originalReleaseDate}</span>}
          <span>{engineShortLabel(work.engineFamily, locale)}</span>
          <span>{languageLabel(work.language, locale)}</span>
        </div>
      </div>
      <div className="col-span-2 min-w-0 space-y-2.5 sm:col-span-1 sm:col-start-2">
        <p className="line-clamp-3 wrap-anywhere text-sm leading-relaxed text-muted sm:line-clamp-2">
          {work.description || t("work.noDescription")}
        </p>
        {character || work.tags.length ? (
          <div className="flex min-w-0 items-center gap-1.5">
            {character && (
              <Badge variant="subtle" className="min-w-0 gap-1">
                <UserRound aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{character}</span>
              </Badge>
            )}
            {work.tags.map((tag) => (
              <Badge variant="neutral" className="min-w-0" key={tag}>
                <span className="truncate">{tag}</span>
              </Badge>
            ))}
          </div>
        ) : null}
        {work.stats && <WorkPopularityStats stats={work.stats} showLabels />}
      </div>
    </article>
  );
}
