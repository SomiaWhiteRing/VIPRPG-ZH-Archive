import { RichMessage } from "@/app/components/ui/rich-message";
import { useMessages } from "@/lib/i18n/react";
import { CharacterIndexBrowser } from "@/app/characters/character-index-browser";
import { buttonVariants } from "@/app/components/ui/button";
import { PageContainer } from "@/app/components/ui/page-container";
import { PageHeader } from "@/app/components/ui/page-header";
import { FolderPen } from "lucide-react";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import type { loader } from "./page.server";

export function CharactersView({ query, data: index, canEdit, canEditIndex }: Awaited<ReturnType<typeof loader>>) {
  // Navigation restores a matching cached index before the view renders.
  const data = index!;
  const t = useMessages();
  return (
    <PageContainer>
      <PageHeader
        compact
        title={t("character.index")}
        actions={
          <>
            <span className="text-sm text-muted">
              <RichMessage id="character.count" values={{ count: data.characters.length }} components={{ emphasis: children => <strong key="count" className="tabular-nums text-foreground">{children}</strong> }} />
            </span>
            {canEditIndex ? (
              <Link
                aria-label={t("character.editIndex")}
                className={buttonVariants({ variant: "ghost", size: "icon" })}
                to="/admin/characters/index"
                prefetch="none"
                title={t("character.editIndex")}
              >
                <FolderPen aria-hidden />
              </Link>
            ) : null}
          </>
        }
      />

      <div className="mt-5">
        <CharacterIndexBrowser
          canEdit={canEdit}
          canEditIndex={canEditIndex}
          data={data}
          initialQuery={query}
          key={query}
        />
      </div>
    </PageContainer>
  );
}
