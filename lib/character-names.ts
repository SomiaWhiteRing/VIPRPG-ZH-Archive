import type { UiLocale } from "@/lib/i18n/locale";
import { preferOriginal } from "@/lib/i18n/content-names";
import { normalizeEntityName } from "@/lib/entity-name";

export type CharacterNameLanguage = "ja" | "zh";

export const CHARACTER_ROLE_LABELS = {
  main: "主角",
  supporting: "配角",
  cameo: "客串",
  mentioned: "提及",
  other: "其他",
} as const;

export type CharacterRoleKey = keyof typeof CHARACTER_ROLE_LABELS;

export function isCharacterRoleKey(value: unknown): value is CharacterRoleKey {
  return typeof value === "string" && Object.hasOwn(CHARACTER_ROLE_LABELS, value);
}

export type CharacterAliasSuggestion = {
  name: string;
  language: CharacterNameLanguage;
};

export type CharacterPortrait = {
  faceSheetId: number;
  blobSha256: string;
  width: number;
  height: number;
  row: number;
  column: number;
};

export type CharacterPortraitChoice = {
  blobSha256: string;
  row: number;
  column: number;
};

export type CharacterFaceSheet = {
  id: number;
  blobSha256: string;
  width: number;
  height: number;
  sourcePageTitle: string | null;
  sourceSectionTitle: string | null;
};

export type CharacterSuggestion = {
  id: number;
  originalName: string;
  primaryName: string;
  defaultPortrait: CharacterPortrait | null;
  faceSheets: CharacterFaceSheet[];
  aliases: CharacterAliasSuggestion[];
  workCount: number;
};

export type CharacterSelection =
  | {
      kind: "existing";
      characterId: number;
      originalName: string;
      displayName: string;
    }
  | {
      kind: "new";
      originalName: string;
      primaryName: string;
      displayName: string;
    };

export type CharacterCreditSelection = {
  selection: CharacterSelection;
  roleKey: CharacterRoleKey;
  portrait: CharacterPortraitChoice | null;
  faceSheetBlobSha256s: string[];
};

export function characterNameKey(value: string): string {
  return normalizeEntityName(value).toLowerCase();
}

export function characterSelectionKey(value: CharacterSelection): string {
  return value.kind === "existing"
    ? `existing:${value.characterId}`
    : `new:${characterNameKey(value.originalName)}`;
}

// In the editor the work-specific credit remains visible even when the original comes first.
export function characterCreditLabel(locale: UiLocale, selection: Pick<CharacterSelection, "originalName" | "displayName">, paired = false) {
  return preferOriginal(locale)
    ? formatCharacterNamePair(selection.originalName, selection.displayName)
    : paired ? formatCharacterNamePair(selection.displayName, selection.originalName) : selection.displayName;
}

export function formatCharacterNamePair(name: string, otherName: string): string {
  if (!name || !otherName || name === otherName) return name || otherName;
  return `${name} (${otherName})`;
}
