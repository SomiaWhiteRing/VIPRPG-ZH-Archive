import { parseUiLocale, DEFAULT_UI_LOCALE } from "@/lib/i18n/locale";
import { readInitialIndex } from "@/app/characters/index-client";
import { hydrateRoot } from "react-dom/client";
import type { ComponentProps } from "react";
import { CharactersView } from "@/app/characters/view";
import { Island, type DocumentLocation } from "./island";

export function Characters({ location, data }: { location: DocumentLocation; data: ComponentProps<typeof CharactersView> }) {
  return <Island {...location}><CharactersView {...data} /></Island>;
}

// Static markup stays readable before the browser restores the interactive tree.
// If an edit landed between the two reads, mount the current revision instead.
export function mountCharacterIndex(root: HTMLElement) {
  const locale = parseUiLocale(document.documentElement.lang) ?? DEFAULT_UI_LOCALE;
  const { data, stamp } = readInitialIndex();
  const page = <Characters location={{ locale, path: "/characters" }}
    data={{ locale, data, stamp, query: "", canEdit: false, canEditIndex: false }} />;
  hydrateRoot(root, page);
}
