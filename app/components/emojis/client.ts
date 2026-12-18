import { requestJsonValue } from "@/lib/ui/api-response";
import { translate } from "@/lib/i18n/core";
import { DEFAULT_UI_LOCALE, parseUiLocale, UI_LOCALE_PARAM } from "@/lib/i18n/locale";

import { type FaceEmoji, type FaceEmojiCell, emojiToken } from "@/lib/face-emojis";

import type { ClipboardEvent } from "react";

export function emojiCells(cells: FaceEmojiCell[]): FaceEmojiCell[] {
  return cells.map(({ blobSha256, row, column, flipped }) => ({
    blobSha256,
    row,
    column,
    flipped,
  }));
}

export function copyFaceEmojis(event: ClipboardEvent<HTMLElement>) {
  if (
    event.target instanceof HTMLElement &&
    event.target.closest('input,textarea,[contenteditable="true"]')
  )
    return;
  const selection = window.getSelection();
  if (!selection?.rangeCount || event.defaultPrevented) return;
  const content = document.createElement("div");
  content.appendChild(selection.getRangeAt(0).cloneContents());
  const cells = content.querySelectorAll<HTMLElement>("[data-face-emoji]");
  if (!cells.length) return;
  event.clipboardData.setData("text/html", content.innerHTML);
  for (const cell of cells)
    cell.replaceWith(emojiToken(Number(cell.dataset.faceEmoji)));
  for (const lineBreak of content.querySelectorAll("br"))
    lineBreak.replaceWith("\n");
  for (const block of content.querySelectorAll("p,div,li"))
    block.appendChild(document.createTextNode("\n"));
  event.clipboardData.setData(
    "text/plain",
    content.innerText || content.textContent || "",
  );
  event.preventDefault();
}
export async function emojiRequest<T>(
  url = "/api/emojis",
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const locale = parseUiLocale(document.documentElement.lang) ?? DEFAULT_UI_LOCALE;
  const target = new URL(url, window.location.origin);
  if (target.origin === window.location.origin && !target.searchParams.has(UI_LOCALE_PARAM)
    && (locale !== DEFAULT_UI_LOCALE || new URLSearchParams(window.location.search).has(UI_LOCALE_PARAM))) {
    target.searchParams.set(UI_LOCALE_PARAM, locale);
  }
  // The shared character picker also reads showcase pages without an ok envelope.
  return requestJsonValue<T>(target.href, {
    credentials: "same-origin", signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  }, translate(locale, "emoji.source.failed"));
}
export async function resolveEmojis(
  ids: number[],
  signal?: AbortSignal,
): Promise<FaceEmoji[]> {
  const result: FaceEmoji[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const params = new URLSearchParams({ op: "resolve" });
    ids
      .slice(start, start + 100)
      .forEach((id) => params.append("id", String(id)));
    result.push(
      ...(
        await emojiRequest<{ emojis: FaceEmoji[] }>(
          `/api/emojis?${params}`,
          undefined,
          signal,
        )
      ).emojis,
    );
  }
  return result;
}
