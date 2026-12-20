import { itemName } from "@/lib/i18n/content-names";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { useEffect, useRef, useState } from "react";
import { Check, Plus } from "lucide-react";
import * as Popover from "@/app/components/ui/popover";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { Button } from "@/app/components/ui/button";
import { useToast } from "@/app/components/ui/toast";
import { emojiInGroup, type FaceEmoji, type EmojiLibraryData } from "@/lib/face-emojis";
import { FaceEmojiImage } from "@/app/components/ui/face-emoji-image";
import { emojiCells, emojiRequest } from "./client";
import { readEmojiGroup } from "./group-selection";

export function FaceEmojiView({
  emoji,
  allowCollect = true,
}: {
  emoji: FaceEmoji | null;
  allowCollect?: boolean;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [addedId, setAddedId] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const activation = useRef<"hover" | "pointer" | "keyboard">("pointer");
  const timers = useRef<{
    open?: ReturnType<typeof setTimeout>;
    close?: ReturnType<typeof setTimeout>;
  }>({});
  const collecting = useRef(false);
  useEffect(() => {
    if (addedId === null) return;
    const timer = setTimeout(() => {
      collecting.current = false;
      setOpen(false);
      setAddedId(null);
    }, 1000);
    return () => clearTimeout(timer);
  }, [addedId]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      clearTimeout(pending.open);
      clearTimeout(pending.close);
    };
  }, []);
  function clearTimers() {
    clearTimeout(timers.current.open);
    clearTimeout(timers.current.close);
  }
  function changeOpen(value: boolean) {
    if (!value && collecting.current) return;
    clearTimers();
    setOpen(value);
  }
  function closeAfterHover() {
    clearTimers();
    if (activation.current !== "hover" || collecting.current) return;
    timers.current.close = setTimeout(() => {
      if (!content.current?.contains(document.activeElement)) changeOpen(false);
    }, 200);
  }
  if (!emoji?.available)
    return (
      <span className="mx-0.5 inline-flex align-bottom">
        <FaceEmojiImage emoji={emoji} size={48} />
      </span>
    );
  const added = addedId === emoji.id;
  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          size="icon"
          ref={trigger}
          type="button"
          className="mx-0.5 inline-flex size-12 cursor-pointer rounded-none align-bottom focus-visible:outline-2 focus-visible:outline-primary"
          aria-label={allowCollect ? t("emoji.picker.viewCollect") : t("emoji.picker.view")}
          onPointerEnter={(event) => {
            if (
              event.pointerType !== "mouse" ||
              !window.matchMedia("(hover: hover)").matches
            )
              return;
            clearTimers();
            if (open) return;
            timers.current.open = setTimeout(() => {
              activation.current = "hover";
              setOpen(true);
            }, 150);
          }}
          onPointerLeave={closeAfterHover}
          onPointerDown={() => {
            clearTimers();
            activation.current = "pointer";
          }}
          onKeyDown={() => {
            clearTimers();
            activation.current = "keyboard";
          }}
        >
          <FaceEmojiImage emoji={emoji} size={48} />
        </Button>
      </Popover.Trigger>
      <Popover.Portal anchorRef={trigger}>
        <Popover.Content
          ref={content}
          side="top"
          sideOffset={6}
          collisionPadding={12}
          aria-label={t("emoji.picker.preview")}
          onPointerEnter={clearTimers}
          onPointerLeave={closeAfterHover}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              !event.currentTarget.matches(":hover") &&
              !trigger.current?.matches(":hover")
            )
              closeAfterHover();
          }}
          onOpenAutoFocus={(event) => {
            if (activation.current !== "keyboard") event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (activation.current !== "keyboard") event.preventDefault();
          }}
          className="z-[70] grid w-44 max-w-[calc(100vw-1.5rem)] justify-items-center gap-3 rounded-lg border border-border bg-raised p-3 text-card-foreground shadow-surface"
        >
          {emoji.sources.length ? (
            <div
              className="emoji-scroll-viewport flex max-h-20 w-full flex-wrap justify-center gap-x-2 gap-y-1 overflow-y-auto text-center text-sm leading-5 text-muted"
              aria-label={t("emoji.picker.characters")}
            >
              {emoji.sources.map((source) => (
                <Link
                  key={source.id}
                  className="min-w-0 [overflow-wrap:anywhere] hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                  to={`/characters/${source.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {itemName(locale, source)}
                </Link>
              ))}
            </div>
          ) : (
            <span className="text-sm text-muted">{t("emoji.picker.noCharacters")}</span>
          )}
          <FaceEmojiImage emoji={emoji} size={96} />
          {allowCollect ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full border-primary text-primary hover:bg-primary/5"
              disabled={busy || added}
              onClick={async () => {
                if (collecting.current) return;
                clearTimers();
                collecting.current = true;
                setBusy(true);
                try {
                  const data = await emojiRequest<EmojiLibraryData>();
                  const groupId = readEmojiGroup(data.userId, data.groups);
                  const favorite = data.emojis.find((item) => item.id === emoji.id);
                  if (!favorite || !emojiInGroup(favorite, groupId))
                    await emojiRequest("/api/emojis", { op: "add", cells: emojiCells([emoji]), groupId });
                  const first = data.emojis[0];
                  if (favorite && first && first.id !== emoji.id)
                    await emojiRequest("/api/emojis", {
                      op: "reorder",
                      id: emoji.id,
                      beforeId: first.id,
                    });
                  setAddedId(emoji.id);
                } catch (error) {
                  collecting.current = false;
                  toast.error(
                    error instanceof Error ? error.message : t("emoji.picker.collectFailed"),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {added ? <Check aria-hidden /> : <Plus aria-hidden />}
              {added ? t("emoji.picker.added") : busy ? t("emoji.picker.adding") : t("emoji.picker.add")}
            </Button>
          ) : null}
          <Popover.Arrow width={12} height={6} className="fill-card" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
