import { Badge } from "@/app/components/ui/badge";
import { WorkListRow } from "@/app/components/work/work-list-row";
import { useVisibleWorkItems } from "@/app/components/work/use-visible-work-items";
import { isCharacterRoleKey } from "@/lib/character-names";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import type {
  CharacterWork,
  CharacterWorkCredit,
} from "@/lib/dto/db/character-detail";

type CharacterNames = { primaryName: string; originalName: string };

export function CharacterWorkList({
  works,
  character,
  standalone = false,
}: {
  works: CharacterWork[];
  character: CharacterNames;
  standalone?: boolean;
}) {
  const t = useMessages();
  const visibleWorks = useVisibleWorkItems(works);
  return (
    <ul className={`m-0 list-none divide-y divide-border p-0 ${standalone ? "border-b border-border" : ""}`}>
      {visibleWorks.map((work) => (
        <li key={work.id}>
          <WorkListRow
            creditsFirst={standalone}
            href={`/games/${work.id}`}
            chineseTitle={work.title}
            originalTitle={work.originalTitle}
            coverBlobSha256={work.coverBlobSha256}
            authorName={work.authorName}
            releaseDate={work.releaseDate}
            engineFamily={work.engineFamily}
            language={work.language}
          >
            {work.credits.map((credit) =>
              credit.spoilerLevel > 0 ? (
                <details className="mt-1.5 text-sm" key={credit.creditId}>
                  <summary className="cursor-pointer text-muted">
                    {t("character.spoilers")}
                  </summary>
                  <CharacterCredit work={credit} character={character} />
                </details>
              ) : (
                <CharacterCredit key={credit.creditId} work={credit} character={character} />
              ),
            )}
          </WorkListRow>
        </li>
      ))}
    </ul>
  );
}

function CharacterCredit({ work, character }: {
  work: CharacterWorkCredit;
  character: CharacterNames;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const role = isCharacterRoleKey(work.roleKey) ? work.roleKey : "other";
  return (
    <div className="mt-1.5 text-sm">
      <Badge variant="credit">{t(`work.role.${role}`)}</Badge>
      {work.displayName !== character.primaryName && (locale === "zh-Hans" || work.displayName !== character.originalName) ? (
        <span className="ml-2 text-muted">{work.displayName}</span>
      ) : null}
      {work.notes ? (
        <p className="m-0 mt-1 text-muted wrap-anywhere">{work.notes}</p>
      ) : null}
    </div>
  );
}
