import { namePair } from "@/lib/i18n/content-names";
import { WorkThumbnail } from "@/app/components/work/work-thumbnail";
import { engineShortLabel, languageLabel } from "@/lib/labels";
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
  const metadata = [
    authorName,
    releaseDate,
    engineFamily ? engineShortLabel(engineFamily, locale) : null,
    language ? languageLabel(language, locale) : null,
  ].filter(Boolean);

  return (
    <article className="flex items-start gap-3.5 py-3.5">
      {index !== undefined ? (
        <span className="w-6 shrink-0 pt-1 text-right font-mono text-xs text-muted">
          {String(index + 1).padStart(2, "0")}
        </span>
      ) : null}
      <Link
        aria-label={t("work.open", { title })}
        className="group relative block aspect-4/3 w-26 shrink-0 overflow-hidden rounded-md border border-border bg-muted/15 sm:w-32"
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
        {metadata.length ? (
          <p className="mt-1 font-mono text-xs text-muted">
            {metadata.join(" / ")}
          </p>
        ) : null}
        {!creditsFirst && children}
      </div>
      {action ? <div className="shrink-0 self-center">{action}</div> : null}
    </article>
  );
}
