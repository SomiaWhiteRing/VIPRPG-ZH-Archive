import { zh } from "./messages/zh-Hans";
import { ja } from "./messages/ja";
import { en } from "./messages/en";
import { DEFAULT_UI_LOCALE, type UiLocale } from "./locale";

export type Dictionary = Record<keyof typeof zh, string>;
export const fallbackLocale = DEFAULT_UI_LOCALE;
export const dictionaries: Partial<Record<UiLocale, Dictionary>> = { "zh-Hans": zh, ja, en };

// Server rendering, command-line tools and the offline app already have every locale.
export function prepareUiLocale(locale: UiLocale) {
  return dictionaries[locale];
}
