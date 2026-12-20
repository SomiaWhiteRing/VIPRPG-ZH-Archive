import { characterName } from "@/lib/i18n/content-names";
import { EmojiDialog } from "@/app/components/emojis/dialog";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { EmojiLibrary } from "@/app/components/emojis/library";
import { ImageLightbox } from "@/app/components/media/image-lightbox";
import { Button } from "@/app/components/ui/button";
import { EmptyState } from "@/app/components/ui/empty-state";
import type { CharacterMaterial } from "@/lib/character-materials";
import { CHARACTER_MATERIAL_CATEGORIES } from "@/lib/character-materials";
import { useEffect, useState } from "react";
import Download from "yet-another-react-lightbox/plugins/download";
import { FaceMaterial, FaceQuickCopyControls } from "./face-quick-copy";

const FACE_SCALE_STORAGE_KEY = "viprpg:face-quick-copy:scale";
const FACE_QUICK_COPY_SESSION_KEY = "viprpg:face-quick-copy:enabled";

export function CharacterMaterials({
  materials,
  character,
  canCollect = false,
}: {
  materials: CharacterMaterial[];
  character: { id: number; primaryName: string; originalName: string };
  canCollect?: boolean;
}) {
  const t = useMessages();
  const name = characterName(useUiLocale(), character);
  const [collect, setCollect] = useState<CharacterMaterial | null>(null);
  const [active, setActive] = useState(-1);
  const [quickCopy, setQuickCopy] = useState(false);
  const [faceScale, setFaceScale] = useState(2);
  const groups = CHARACTER_MATERIAL_CATEGORIES.map(({ kind }) => ({
    kind,
    label: t(`character.material.${kind}`),
    items: materials.filter((material) => material.kind === kind),
  })).filter(({ items }) => items.length);
  const ordered = groups.flatMap(({ items }) => items);
  const indices = new Map(
    ordered.map((material, index) => [material.id, index]),
  );

  useEffect(() => {
    try {
      setQuickCopy(sessionStorage.getItem(FACE_QUICK_COPY_SESSION_KEY) === "1");
    } catch { /* Storage may be unavailable. */ }
    try {
      const stored = Number(localStorage.getItem(FACE_SCALE_STORAGE_KEY));
      if (Number.isInteger(stored) && stored >= 1 && stored <= 4) setFaceScale(stored);
    } catch { /* Storage may be unavailable. */ }
  }, []);

  if (!materials.length)
    return <EmptyState title={t("character.emptyMaterials")} variant="plain" />;

  return (
    <>
      <div className="grid gap-6">
        {groups.map(({ kind, label: category, items }) => (
          <section aria-label={category} key={kind}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{category}</h2>
              {kind === "faceset" ? (
                <FaceQuickCopyControls
                  enabled={quickCopy}
                  onEnabledChange={(enabled) => {
                    setQuickCopy(enabled);
                    try { sessionStorage.setItem(FACE_QUICK_COPY_SESSION_KEY, enabled ? "1" : "0"); }
                    catch { /* Keep using the selected mode for this page. */ }
                  }}
                  scale={faceScale}
                  onScaleChange={(scale) => {
                    setFaceScale(scale);
                    try { localStorage.setItem(FACE_SCALE_STORAGE_KEY, String(scale)); }
                    catch { /* Keep using the selected scale for this page. */ }
                  }}
                />
              ) : null}
            </div>
            <ul className={`m-0 list-none items-start gap-2 p-0 ${kind === "faceset" ? "grid grid-cols-2 sm:flex sm:flex-wrap" : "flex flex-wrap"}`}>
              {items.map((material) => {
                const index = indices.get(material.id)!;
                const src = `/api/media/blobs/${material.blobSha256}`;
                const label = t("character.materialLabel", { name, category, index: index + 1 });
                return (
                  <li className="min-w-0 max-w-full" key={material.id}>
                    {kind === "faceset" ? (
                      <FaceMaterial
                        key={src}
                        sheet={material}
                        label={label}
                        quickCopy={quickCopy}
                        scale={faceScale}
                        onPreview={() => setActive(index)}
                      />
                    ) : (
                      <Button
                        aria-label={t("character.preview", { label })}
                        className="block h-auto min-h-0 max-w-full rounded-none p-0 hover:bg-transparent"
                        onClick={() => setActive(index)}
                        type="button"
                        variant="ghost"
                      >
                        <img
                          alt={label}
                          className="block h-auto max-w-full [image-rendering:pixelated]"
                          height={material.height}
                          src={src}
                          width={material.width}
                          loading="lazy"
                        />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      <EmojiDialog
        open={!!collect}
        onOpenChange={(open) => {
          if (!open) setCollect(null);
        }}
        title={t("character.collectEmojiNamed", { name })}
      >
        {collect ? (
          <EmojiLibrary
            key={collect.id}
            initialCharacter={{ id: character.id, name: character.primaryName, originalName: character.originalName }}
            initialSheet={{
              id: Number(collect.id.split(":").at(-1)),
              blobSha256: collect.blobSha256,
              width: collect.width,
              height: collect.height,
            }}
          />
        ) : null}
      </EmojiDialog>
      {active >= 0 ? (
        <ImageLightbox
          open
          close={() => setActive(-1)}
          index={active}
          on={{ view: ({ index }) => setActive(index) }}
          toolbar={{
            buttons: [
              ...(canCollect && ordered[active]?.kind === "faceset"
                ? [
                    <Button
                      variant="ghost"
                      size="sm"
                      key="collect-emoji"
                      type="button"
                      className="yarl__button font-normal"
                      onClick={() => {
                        setCollect(ordered[active]);
                        setActive(-1);
                      }}
                    >
                      {t("character.collectEmoji")}
                    </Button>,
                  ]
                : []),
              "close",
            ],
          }}
          slides={ordered.map((material) => ({
            src: `/api/media/blobs/${material.blobSha256}`,
            width: material.width,
            height: material.height,
            alt: name,
          }))}
          plugins={[Download]}
          pixelated
          labels={{ Download: t("character.downloadOriginal") }}
        />
      ) : null}
    </>
  );
}
