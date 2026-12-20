import { namePair } from "@/lib/i18n/content-names";
import { WorkThumbnail } from "@/app/components/work/work-thumbnail";
import { engineShortLabel, languageLabel } from "@/lib/labels";
import type { GameLibrarySummary } from "@/lib/dto/db/game-library";
import type { ReactNode } from "react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages, useUiLocale } from "@/lib/i18n/react";

export function WorkListRow({
  href,
  chineseTitle,
  originalTitle,
  coverBlobSha256,
  coverSrc,
  authorName,
  releaseDate,
  library,
  engineFamily,
  language,
  index,
  action,
  children,
  creditsFirst = false,
}: {
  href: string;
  chineseTitle: string | null;
  originalTitle: string;
  coverBlobSha256?: string | null;
  coverSrc?: string | null;
  authorName?: string;
  releaseDate?: string | null;
  library?: Pick<GameLibrarySummary, "genre" | "originalReleaseDate">;
  engineFamily?: string;
  language?: string;
  index?: number;
  action?: ReactNode;
  children?: ReactNode;
  creditsFirst?: boolean;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const { primary: title, secondary } = namePair(locale, chineseTitle, originalTitle);
  const engine = engineFamily ? engineShortLabel(engineFamily, locale) : null;
  const lang = language ? languageLabel(language, locale) : null;
  const metadata = [authorName, releaseDate, engine, lang].filter(Boolean);

  const row = (
    <article className={library
      ? "flex items-start gap-[9px] py-3 @min-[376px]/library-row:gap-[11px] @min-[529px]/library-row:items-center @min-[741px]/library-row:gap-3.5"
      : "flex items-start gap-3.5 py-3.5"}>
      {index !== undefined ? (
        <span className="w-6 shrink-0 pt-1 text-right font-mono text-xs text-muted">
          {String(index + 1).padStart(2, "0")}
        </span>
      ) : null}
      <Link
        aria-label={t("work.open", { title })}
        className={`group relative block aspect-4/3 shrink-0 overflow-hidden rounded-md border border-border bg-muted/15 ${library
          ? "w-[70px] @min-[376px]/library-row:w-[84px] @min-[529px]/library-row:w-22 @min-[631px]/library-row:w-28"
          : "w-26 sm:w-32"}`}
        to={href}
      >
        <WorkThumbnail
          blobSha256={coverBlobSha256}
          src={coverSrc}
          width={128}
          height={96}
          imageClassName="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
          fallback={t("work.noCover")}
          fallbackClassName="flex h-full items-center justify-center px-1 text-center font-mono text-[10.5px] text-muted"
        />
      </Link>
      <div className="min-w-0 flex-1 wrap-anywhere">
        <Link
          className="text-[15.5px] font-bold leading-[1.45] hover:text-primary hover:underline hover:underline-offset-3"
          to={href}
        >
          {title}
        </Link>
        {secondary ? (
          <p className="mt-0.5 text-[12.5px] text-muted">{secondary}</p>
        ) : null}
        {creditsFirst && children}
        {library ? (
          <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted @max-[529px]/library-row:gap-x-2">
            {library.genre && <span className="text-[13px] font-semibold text-secondary @min-[631px]/library-row:hidden">{library.genre}</span>}
            {authorName && <span>{authorName}</span>}
            {library.originalReleaseDate && <span className="@min-[631px]/library-row:hidden">{library.originalReleaseDate}</span>}
            {engine && <span>{engine}</span>}
            {lang && <span>{lang}</span>}
          </p>
        ) : metadata.length ? (
          <p className="mt-1 font-mono text-xs text-muted">
            {metadata.join(" / ")}
          </p>
        ) : null}
        {!creditsFirst && children}
      </div>
      {library && (
        <div className="hidden w-[90px] shrink-0 gap-1 wrap-anywhere text-xs text-muted @min-[631px]/library-row:grid @min-[741px]/library-row:w-[108px]">
          {library.genre && <span className="text-[13px] font-semibold text-secondary">{library.genre}</span>}
          {library.originalReleaseDate && <span className="font-mono">{library.originalReleaseDate}</span>}
        </div>
      )}
      {library ? action : action ? <div className="shrink-0 self-center">{action}</div> : null}
    </article>
  );
  return library ? <div className="@container/library-row">{row}</div> : row;
}
