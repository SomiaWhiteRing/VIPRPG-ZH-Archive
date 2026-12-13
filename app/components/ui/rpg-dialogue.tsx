import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMessages } from "@/lib/i18n/react";
import { Settings } from "lucide-react";
import { drawSeaDialogue, layoutSeaDialogue, SEA_ASSETS, SEA_LINE_HEIGHT, SEA_MAX_LINES, SEA_TEXT_TOP, SEA_WINDOW_HEIGHT, SEA_WINDOW_WIDTH, seaTextLeft } from "@/lib/ui/eternal-sea";
import type { SeaMessage, SeaGlyph } from "@/lib/dto/sea";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";

type Images = Parameters<typeof drawSeaDialogue>[1];
const translations = new WeakMap<Element, () => void>();

// One observer for the room. Translation tools edit the continuous source
// spans, not the selection overlay or the bitmap.
export function RpgDialogues({ messages, images }: {
  messages: SeaMessage[];
  images: Images | null | undefined;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const observer = new MutationObserver(records => {
      const changed = new Set<() => void>();
      for (const { target } of records) {
        const element = target instanceof Element ? target : target.parentElement;
        const source = element?.closest("[data-sea-source]");
        const sync = source && translations.get(source);
        if (sync) changed.add(sync);
      }
      for (const sync of changed) sync();
    });
    observer.observe(list.current!, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return <div ref={list} className="sea-messages">
    {messages.map(message => <RpgDialogue key={message.id} {...message} images={images} />)}
  </div>;
}

// Only merge predictable monospace runs. Combining marks, alternate
// advances, emoji and explicit line breaks retain their own coordinates.
function selectionRuns(placements: SeaGlyph[]) {
  const runs: { text: string; row: number; x: number; width: number; step: number }[] = [];
  for (const { character, row, x, width } of placements) {
    const step = width === 12 && /^[\u3041-\u3096\u30a1-\u30fa\u4e00-\u9fff]$/u.test(character) ? 12
      : width === 6 && /^[ -~]$/.test(character) ? 6 : 0;
    const prev = runs.at(-1);
    if (step && prev?.row === row && prev.step === step && prev.x + prev.width === x) {
      prev.text += character;
      prev.width += step;
    } else runs.push({ text: character, row, x, width, step });
  }
  return runs;
}

const RpgDialogue = memo(function RpgDialogue({ name, body, faceIndex, avatarUrl, side, anonymous, portrait, images }:
  SeaMessage & { images: Images | null | undefined }) {
  const t = useMessages();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLSpanElement>(null);
  const failed = images === null;
  const [translation, setTranslation] = useState<{ sourceName: string; sourceBody: string; name: string; body: string }>();
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string>();
  const imageUrl = portrait ? `/api/media/blobs/${portrait.blobSha256}` : avatarUrl;
  const showAvatar = Boolean(imageUrl && failedAvatarUrl !== imageUrl);
  const original = useMemo(() => layoutSeaDialogue(name, body), [name, body]);
  const sourceBody = original.bodyText;
  const { placements } = useMemo(() => {
    if (translation?.sourceName !== name || translation.sourceBody !== body) return original;
    return layoutSeaDialogue(translation.name, body, translation.body === sourceBody ? undefined : translation.body);
  }, [name, body, sourceBody, original, translation]);
  const lines = placements.at(-1)!.row + 1;
  const height = SEA_WINDOW_HEIGHT + Math.max(0, lines - SEA_MAX_LINES) * SEA_LINE_HEIGHT;

  const runs = useMemo(() => selectionRuns(placements), [placements]);
  useLayoutEffect(() => {
    const source = sourceRef.current!;
    // Browser translation replaces the continuous text. The bitmap and the
    // selection then use the same layout, including after restoring the original.
    function syncTranslation() {
      const translatedName = nameRef.current?.textContent ?? name;
      const translatedBody = bodyRef.current?.textContent ?? sourceBody;
      setTranslation(translatedName === name && translatedBody === sourceBody ? undefined
        : { sourceName: name, sourceBody: body, name: translatedName, body: translatedBody });
    }
    translations.set(source, syncTranslation);
    return () => { translations.delete(source); };
  }, [name, body, sourceBody]);

  useLayoutEffect(() => {
    if (images && canvasRef.current) {
      drawSeaDialogue(canvasRef.current, showAvatar ? { ...images, faces: undefined } : images, placements, faceIndex, side);
    }
  }, [images, placements, faceIndex, showAvatar, side]);
  return (
    <article className="sea-dialogue" data-side={side} style={height === SEA_WINDOW_HEIGHT ? undefined : { aspectRatio: `${SEA_WINDOW_WIDTH} / ${height}` }}>
      <div className={failed ? "sea-dialogue-fallback" : "sea-dialogue-source"} ref={sourceRef} data-sea-source translate="yes">
        <p><span ref={nameRef}>{name}</span>：</p>
        <p>「<span ref={bodyRef}>{sourceBody}</span>」</p>
      </div>
      <canvas aria-hidden="true" hidden={failed} width={SEA_WINDOW_WIDTH} height={height} ref={canvasRef} />
      {!failed && showAvatar && (portrait
        ? <span className="sea-dialogue-avatar" onErrorCapture={() => setFailedAvatarUrl(imageUrl)}>
            <CharacterPortrait displayName="" portrait={portrait} fillHeight className="sea-character-face" />
          </span>
        : <img src={avatarUrl} width={48} height={48} alt="" className="sea-dialogue-avatar" onError={() => setFailedAvatarUrl(imageUrl)} />)}
      {!failed && <p className="sea-dialogue-text" translate="no" aria-hidden="true">
        {runs.map((glyph, index) => (
          <span key={index} className="sea-text-glyph" style={{
            left: `${(seaTextLeft(side) + glyph.x) * 100 / SEA_WINDOW_WIDTH}%`,
            top: `${(SEA_TEXT_TOP + glyph.row * SEA_LINE_HEIGHT) * 100 / height}%`,
            width: `${glyph.width * 100 / SEA_WINDOW_WIDTH}%`,
            height: `${SEA_LINE_HEIGHT * 100 / height}%`,
            letterSpacing: glyph.width <= glyph.step ? undefined :
              glyph.step === 6 ? "calc(1.875cqw - 1ch)" : glyph.step === 12 ? "calc(3.75cqw - 1ic)" : undefined,
          }}>{glyph.text}</span>
        ))}
      </p>}
      {anonymous && !failed && <span className="sea-dialogue-mark" role="img" aria-label={t("sea.anonymousMarker")}>
        <Settings aria-hidden="true" />
      </span>}
    </article>
  );
});

export function RpgFace({ index, avatarUrl, portrait }: Pick<SeaMessage, "avatarUrl" | "portrait"> & { index: number }) {
  if (portrait) return <CharacterPortrait displayName="" portrait={portrait} fillHeight className="block h-full w-full rounded-none border-0" />;
  return avatarUrl ? <img src={avatarUrl} width={48} height={48} alt="" className="block size-full object-cover" /> : (
    <span
      aria-hidden="true"
      className="block size-full bg-[length:400%_400%] bg-no-repeat [image-rendering:pixelated]"
      style={{
        backgroundImage: `url(${SEA_ASSETS}/faces.png)`,
        backgroundPosition: `${(index % 4) * 100 / 3}% ${Math.floor(index / 4) * 100 / 3}%`,
      }}
    />
  );
}
