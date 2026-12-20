import type { UiLocale } from "./locale";

export function preferOriginal(locale: UiLocale) {
  return locale !== "zh-Hans";
}

// Editable fields keep their own keys and values, even when one is empty.
export function nameOrder<const C, const O>(locale: UiLocale, chinese: C, original: O) {
  return preferOriginal(locale) ? [original, chinese] : [chinese, original];
}

// Keep both source fields intact for editing, searching and language-neutral caches.
export function preferredName(locale: UiLocale, chinese: string | null, original: string | null) {
  return (preferOriginal(locale) ? original || chinese : chinese || original) || "";
}

export function namePair(locale: UiLocale, chinese: string | null, original: string | null) {
  const primary = preferredName(locale, chinese, original);
  const other = primary === original ? chinese : original;
  return { primary, secondary: other && other !== primary ? other : null };
}

export function itemName(locale: UiLocale, item: { name: string; originalName?: string | null }) {
  return preferredName(locale, item.name, item.originalName ?? null);
}

export function workTitle(locale: UiLocale, work: { chineseTitle: string | null; originalTitle: string }) {
  return preferredName(locale, work.chineseTitle, work.originalTitle);
}

export function characterName(locale: UiLocale, character: { primaryName: string; originalName: string }) {
  return preferredName(locale, character.primaryName, character.originalName);
}
