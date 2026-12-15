import { DEFAULT_UI_LOCALE, parseUiLocale, type UiLocale } from "./locale";
import type { Dictionary } from "./dictionaries";

// Each document supplies its resolved locale, including account preferences.
export const fallbackLocale = parseUiLocale(document.documentElement.lang) ?? DEFAULT_UI_LOCALE;
export const dictionaries: Partial<Record<UiLocale, Dictionary>> = {};

export async function prepareUiLocale(locale: UiLocale) {
  return dictionaries[locale] ??= locale === "ja" ? (await import("./messages/ja")).ja
    : locale === "en" ? (await import("./messages/en")).en : (await import("./messages/zh-Hans")).zh;
}

await prepareUiLocale(fallbackLocale);
