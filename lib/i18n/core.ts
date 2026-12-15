import { IntlMessageFormat, type FormatXMLElementFn } from "intl-messageformat";
import type { UiLocale } from "./locale";
import { dictionaries, fallbackLocale, type Dictionary } from "./dictionaries";

export type MessageKey = keyof Dictionary;
export function isMessageKey(value: unknown): value is MessageKey {
  return typeof value === "string" && Object.hasOwn(dictionaries[fallbackLocale]!, value);
}

const formatters = new Map<string, IntlMessageFormat>();

export function formatMessage<T>(locale: UiLocale, id: MessageKey, values?: Record<string, string | number | FormatXMLElementFn<T>>) {
  const language = dictionaries[locale] ? locale : fallbackLocale;
  const key = `${language}:${id}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    const message = dictionaries[language]![id];
    formatter = new IntlMessageFormat(message ?? dictionaries[fallbackLocale]![id], message === undefined ? fallbackLocale : language);
    formatters.set(key, formatter);
  }
  return formatter.format<T>(values);
}

export function translate(locale: UiLocale, id: MessageKey, values?: Record<string, string | number>) {
  return formatMessage<string>(locale, id, values).toString();
}
