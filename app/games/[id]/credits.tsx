import { preferredName } from "@/lib/i18n/content-names";
import { WorkCard } from "@/app/components/work/work-card";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";
import { EmptyState } from "@/app/components/ui/empty-state";
import { publicRelationLabel } from "./public-relations";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { formatCharacterNamePair, isCharacterRoleKey } from "@/lib/character-names";
import type { GameDetailData } from "./detail.server";

export function GameCredits({ work, relationCards }: { work: Pick<GameDetailData["work"], "id" | "characters">; relationCards: GameDetailData["relationCards"] }) {
  const t = useMessages();
  const locale = useUiLocale();
  const relationGroups = new Map<string, typeof relationCards>();
  for (const relation of relationCards) {
    const group = relationGroups.get(relation.type);
    if (group) group.push(relation);
    else relationGroups.set(relation.type, [relation]);
  }

  return (
    <>
      {work.characters.length ? (
        <section
          aria-labelledby="cast-title"
          className="scroll-mt-28 border-t border-border py-4.5"
          id="sec-cast"
        >
          <div className="mb-3.5 flex items-baseline justify-between gap-4">
            <h2 className="m-0 text-base font-bold" id="cast-title">
              {t("work.cast")}
            </h2>
            <Link
              aria-label={t("work.allCast")}
              className="shrink-0 whitespace-nowrap text-sm font-medium text-secondary hover:underline"
              to={`/games/${work.id}/characters`}
            >
              {t("work.more")}
            </Link>
          </div>
          <div
            aria-label={t("work.castList")}
            className="flex gap-2.5 overflow-x-auto pb-1.5 [scroll-snap-type:x_proximity] scrollbar-thin"
          >
            <GameCast characters={work.characters} />
          </div>
        </section>
      ) : null}

      {relationCards.length ? (
        <section
          aria-labelledby="relations-title"
          className="scroll-mt-28 border-t border-border py-4.5"
          id="sec-relations"
        >
          <span aria-hidden="true" className="sr-only" id="relations" />
          <div className="mb-3.5 flex items-baseline justify-between gap-4">
            <h2 className="m-0 text-base font-bold" id="relations-title">
              {t("work.related")}
            </h2>
            {relationCards.length ? (
              <Link
                aria-label={t("work.allRelated")}
                className="shrink-0 whitespace-nowrap text-sm font-medium text-secondary hover:underline"
                to={`/games/${work.id}/related`}
              >
                {t("work.more")}
              </Link>
            ) : null}
          </div>
          {relationCards.length ? (
            <div className="flex snap-x snap-proximity items-stretch gap-3 overflow-x-auto pb-1.5 scrollbar-thin">
              {Array.from(relationGroups, ([type, relations]) => (
                <div
                  className="shrink-0 border-l border-border pl-3 first:border-l-0 first:pl-0"
                  key={type}
                >
                  <h3 className="mb-2 text-sm font-normal text-muted">
                    {publicRelationLabel(type, locale)}
                  </h3>
                  <div className="flex gap-3">
                    {relations.map((relation) => (
                      <div className="w-[150px] shrink-0 snap-start" key={relation.key}>
                        <WorkCard
                          href={relation.href}
                          title={relation.title}
                          coverBlobSha256={relation.coverBlobSha256}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title={t("work.noRelated")} variant="plain" />
          )}
        </section>
      ) : null}
    </>
  );
}

export function GameCast({ characters }: { characters: GameDetailData["work"]["characters"] }) {
  const t = useMessages();
  const locale = useUiLocale();
  return characters.map((character, index) => {
    const name = preferredName(locale, character.displayName, character.originalName);
    const customName = character.displayName !== character.primaryName && character.displayName !== name;
    return (
      <Link
        className="group grid basis-24 shrink-0 content-start gap-1 text-foreground"
        to={`/characters/${character.id}`}
        key={`${character.id}:${index}`}
      >
        <CharacterPortrait
          className="w-full text-2xl transition-shadow duration-150 group-hover:shadow-[0_3px_10px_rgb(23_33_43/14%)]"
          displayName={name}
          portrait={character.portrait}
          size={96}
          toneKey={index}
        />
        <span className="text-sm font-semibold wrap-anywhere">
          {customName ? formatCharacterNamePair(name, character.displayName) : name}
        </span>
        <span
          className={`inline-flex justify-self-start rounded-full border border-border bg-card px-2 py-[0.05rem] font-mono text-xs text-muted ${character.roleKey === "main" ? "border-primary/40 bg-primary/10 text-secondary" : ""}`}
        >
          {t(`work.role.${isCharacterRoleKey(character.roleKey) ? character.roleKey : "other"}`)}
        </span>
      </Link>
    );
  });
}
