import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { Card } from "@/app/components/ui/card";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";
import type { CharacterIndexEntry } from "@/lib/character-index";
import { cn } from "@/lib/ui/cn";
import { FolderPen, Pencil } from "lucide-react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";

export function CharacterCard({
  canEdit = false,
  canEditIndex = false,
  categoryId,
  character,
  displayName,
  secondaryName,
  selected = false,
  headingLevel = 4,
  onOpen,
}: {
  canEdit?: boolean;
  canEditIndex?: boolean;
  categoryId?: string | null;
  character: Pick<
    CharacterIndexEntry,
    "id" | "portrait" | "description" | "workCount" | "commentCount" | "materialCount"
  >;
  displayName: string;
  secondaryName: string | null;
  selected?: boolean;
  headingLevel?: 2 | 4;
  onOpen?: () => void;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const Heading = headingLevel === 2 ? "h2" : "h4";
  return (
    <Card
      aria-label={displayName}
      className={cn(
        "relative isolate flex min-w-0 flex-col gap-3 rounded-sm p-3 shadow-none",
        selected && "border-primary bg-primary/5",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <CharacterPortrait
          className={cn(
            "size-12 shrink-0 rounded-sm",
            !character.portrait && "bg-muted/15 text-muted [text-shadow:none]",
          )}
          displayName={displayName}
          portrait={character.portrait}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-1.5">
            <Heading lang={locale === "zh-Hans" ? "zh-Hans" : "ja"} className="min-w-0 flex-1 wrap-anywhere font-semibold leading-snug">
              <Link
                className="after:absolute after:inset-0 after:rounded-sm hover:text-primary hover:underline focus-visible:after:ring-2 focus-visible:after:ring-primary/30 md:after:hidden"
                to={`/characters/${character.id}`}
                onClick={onOpen}
                prefetch="none"
              >
                {displayName}
              </Link>
            </Heading>
            {canEditIndex ? (
              <Link
                aria-label={t("character.editCategoryInfoNamed", { name: displayName })}
                className="relative z-10 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                to={`/admin/characters/index?${new URLSearchParams({ character: String(character.id), ...(categoryId ? { category: categoryId } : {}) })}`}
                onClick={onOpen}
                prefetch="none"
                title={t("character.editCategory")}
              >
                <FolderPen aria-hidden size={13} />
              </Link>
            ) : null}
            {canEdit ? (
              <Link
                aria-label={t("character.editInfoNamed", { name: displayName })}
                className="relative z-10 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                to={`/admin/characters/${character.id}`}
                onClick={onOpen}
                prefetch="none"
                title={t("character.editInfo")}
              >
                <Pencil aria-hidden size={13} />
              </Link>
            ) : null}
          </div>
          {secondaryName ? (
            <p className="mt-1 wrap-anywhere text-xs leading-relaxed text-muted" lang={locale === "zh-Hans" ? "ja" : "zh-Hans"}>
              {secondaryName}
            </p>
          ) : null}
        </div>
      </div>
      {character.description ? (
        <p className="m-0 line-clamp-2 text-xs leading-relaxed text-muted">
          {character.description}
        </p>
      ) : null}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/70 pt-2 text-xs tabular-nums text-muted">
        <span>{t("favorite.workCount", { count: character.workCount })}</span>
        <span>{t("character.commentCount", { count: character.commentCount })}</span>
        <span>{t("character.materialCount", { count: character.materialCount })}</span>
      </div>
    </Card>
  );
}
