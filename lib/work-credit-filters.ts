import type { UiLocale } from "./i18n/locale";
import { creatorRoleLabel } from "./labels";

export type CreditSubject = "character" | "creator";
export const creditFilterKeys = {
  character: ["creator"],
  creator: ["job", "character", "creator"],
} as const;
export type CreditFilterKey = (typeof creditFilterKeys)[CreditSubject][number];
export type CreditFilters = Partial<Record<CreditFilterKey, string>>;
export type CreditOption = { value: string; label: string; aliases: string; count: number };
export type CreditFacets = Partial<Record<CreditFilterKey, CreditOption[]>>;
export type CreditMatch = { name: string; job: string };

const MAX_JOB_FILTER_LENGTH = 120;

export function creditJobLabel(job: string, locale?: UiLocale): string {
  return job.startsWith("custom:") ? job.slice(7) : creatorRoleLabel(job, locale);
}

export function readCreditFilters(params: URLSearchParams, subject: CreditSubject): CreditFilters {
  const filters: CreditFilters = {};
  for (const key of creditFilterKeys[subject]) {
    const value = params.get(key);
    if (!value) continue;
    if (key === "character" || key === "creator") {
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) continue;
    } else if (value.length > MAX_JOB_FILTER_LENGTH || /\p{Cc}/u.test(value)) {
      continue;
    }
    filters[key] = value;
  }
  return filters;
}
