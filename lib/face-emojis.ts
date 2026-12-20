import { mentionText } from "./mentions";
import { forumElementText } from "./forum-elements";
import { translate } from "./i18n/core";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./i18n/locale";
import type { CharacterPortrait } from "@/lib/character-names";

export type FaceEmojiCell = { blobSha256: string; row: number; column: number; flipped?: boolean };
export type FaceEmoji = FaceEmojiCell & {
  id: number;
  width: number;
  height: number;
  available: boolean;
  sources: { id: number; name: string; originalName?: string }[];
  users?: number;
  groupIds?: number[];
};
export type EmojiGroup = { id: number; name: string };
export type EmojiGroupMembershipEdit = { includeGroupIds: number[]; excludeGroupIds: number[] };
export type EmojiLibraryData = {
  userId: number;
  emojis: FaceEmoji[];
  groups: EmojiGroup[];
};
export type EmojiCharacter = {
  id: number;
  name: string;
  originalName: string;
  defaultPortrait?: CharacterPortrait | null;
  categoryIds?: string[];
  sortOrder?: number;
};
export type EmojiCategory = {
  id: string;
  parentId: string | null;
  label: string;
  originalName?: string | null;
  sortOrder: number;
};
export type EmojiSheet = {
  id: number;
  blobSha256: string;
  width: number;
  height: number;
};

export const FACE_EMOJI_PATTERN = /:face_([1-9]\d{0,15}):/g;
export function emojiToken(id: number): string {
  return `:face_${id}:`;
}
export function emojiIds(body: string): number[] {
  return [
    ...new Set(
      [...body.matchAll(FACE_EMOJI_PATTERN)]
        .map((match) => Number(match[1]))
        .filter(Number.isSafeInteger),
    ),
  ];
}
export function emojiText(body: string, locale: UiLocale = DEFAULT_UI_LOCALE): string {
  const text = forumElementText(body, translate(locale, "forum.element.placeholder"));
  return mentionText(text.replace(FACE_EMOJI_PATTERN, () => translate(locale, "emoji.inlinePlaceholder")));
}
export function bodyLength(body: string): number {
  return [...mentionText(body.replace(FACE_EMOJI_PATTERN, "\ufffc"))].length;
}
export function forumBodyLength(body: string): number {
  return bodyLength(forumElementText(body));
}
export function emojiCellKey(cell: FaceEmojiCell): string {
  return `${cell.blobSha256}:${cell.row}:${cell.column}${cell.flipped ? ":flip" : ""}`;
}
export function emojiInGroup(emoji: FaceEmoji, groupId: number | null): boolean {
  return groupId === null || !!emoji.groupIds?.includes(groupId);
}
