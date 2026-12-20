import { preferOriginal } from "@/lib/i18n/content-names";
import type { UiLocale } from "@/lib/i18n/locale";

// Only for single-label projections scoped to the current request.
export function workTitleSql(locale: UiLocale) {
  return preferOriginal(locale)
    ? "COALESCE(NULLIF(w.original_title,''),w.chinese_title)"
    : "COALESCE(NULLIF(w.chinese_title,''),w.original_title)";
}

export function characterNameSql(locale: UiLocale, fallback: "ch.primary_name" | "wc.display_name" = "ch.primary_name") {
  return preferOriginal(locale) ? `COALESCE(NULLIF(ch.original_name,''),${fallback})` : fallback;
}
