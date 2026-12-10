import { useEffect, useMemo, useRef, useState } from "react";
import { useMessages } from "@/lib/i18n/react";
import { Settings } from "lucide-react";
import { drawSeaDialogue, layoutSeaDialogue, SEA_ASSETS, SEA_FONT_ATLAS, SEA_LINE_HEIGHT, SEA_MAX_LINES, SEA_TEXT_TOP, SEA_WINDOW_HEIGHT, SEA_WINDOW_WIDTH, seaBitmap, seaTextLeft } from "@/lib/ui/eternal-sea";
import type { SeaMessage } from "@/lib/dto/sea";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";

export function RpgDialogue({ name, body, faceIndex, avatarUrl, side, anonymous, portrait }: SeaMessage) {
  const t = useMessages();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLSpanElement>(null);
  const [failed, setFailed] = useState(false);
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

  useEffect(() => {
    if (!sourceRef.current) return;
    // Browser translation replaces the continuous text. The bitmap and the
    // selection then use the same layout, including after restoring the original.
    function syncTranslation() {
      const translatedName = nameRef.current?.textContent ?? name;
      const translatedBody = bodyRef.current?.textContent ?? sourceBody;
      setTranslation(translatedName === name && translatedBody === sourceBody ? undefined
        : { sourceName: name, sourceBody: body, name: translatedName, body: translatedBody });
    }
    const observer = new MutationObserver(syncTranslation);
    observer.observe(sourceRef.current, { subtree: true, childList: true, characterData: true });
    syncTranslation();
    return () => observer.disconnect();
  }, [name, body, sourceBody]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      seaBitmap(`${SEA_ASSETS}/window.png`),
      seaBitmap(SEA_FONT_ATLAS),
      seaBitmap(`${SEA_ASSETS}/faces.png`),
    ]).then(([window, font, faces]) => {
      if (active && canvasRef.current) {
        drawSeaDialogue(canvasRef.current, { window, font, faces: showAvatar ? undefined : faces }, placements, faceIndex, side);
        setFailed(false);
      }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [placements, faceIndex, showAvatar, side]);
  return (
    <article className="sea-dialogue" data-side={side} style={height === SEA_WINDOW_HEIGHT ? undefined : { aspectRatio: `${SEA_WINDOW_WIDTH} / ${height}` }}>
      <div className={failed ? "sea-dialogue-fallback" : "sea-dialogue-source"} ref={sourceRef} translate="yes">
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
        {placements.map((glyph, index) => (
          <span key={index} className="sea-text-glyph" style={{
            left: `${(seaTextLeft(side) + glyph.x) * 100 / SEA_WINDOW_WIDTH}%`,
            top: `${(SEA_TEXT_TOP + glyph.row * SEA_LINE_HEIGHT) * 100 / height}%`,
            width: `${glyph.width * 100 / SEA_WINDOW_WIDTH}%`,
            height: `${SEA_LINE_HEIGHT * 100 / height}%`,
          }}>{glyph.character}</span>
        ))}
      </p>}
      {anonymous && !failed && <span className="sea-dialogue-mark" role="img" aria-label={t("sea.anonymousMarker")}>
        <Settings aria-hidden="true" />
      </span>}
    </article>
  );
}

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
