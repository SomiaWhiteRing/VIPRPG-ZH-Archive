import { namePair, preferredName } from "@/lib/i18n/content-names";
import { characterNameKey, type CharacterAliasSuggestion, type CharacterNameLanguage, type CharacterPortrait } from "@/lib/character-names";
import { translate } from "@/lib/i18n/core";
import { UI_LOCALES, type UiLocale } from "@/lib/i18n/locale";

export type CharacterCategory = {
  id: string; parentId: string | null; label: string; originalName: string | null;
  sourceUrl: string | null; sortOrder: number;
};
export type CharacterMembership = { categoryId: string; characterId: number; sortOrder: number; displayName: string | null; originalName: string | null };
export type CharacterNameSelection = { characterId: number; displayName: string; originalName: string };
export type CharacterIndexEntry = {
  id: number; key: string; primaryName: string; originalName: string; aliases: CharacterAliasSuggestion[];
  portrait: CharacterPortrait | null; description: string | null; workCount: number; commentCount: number; materialCount: number; sourceUrls: string[];
};
export type CharacterIndexData = { categories: CharacterCategory[]; memberships: CharacterMembership[]; characters: CharacterIndexEntry[] };
export const UNCLASSIFIED_GROUP_ID = "group:unclassified";
export const UNCLASSIFIED_SEARCH_LABELS = (Object.keys(UI_LOCALES) as UiLocale[])
  .map((locale) => translate(locale, "character.uncategorized"))
  .join(" ");
// These are render rows, derived from categories and actual characters; never stored as another identity.
export type CharacterBrowseNode = {
  id: string; kind: "category"; label: string; secondaryName: string | null; sourceUrl: string | null; sortOrder: number; children: CharacterBrowseNode[];
} | {
  id: string; kind: "character"; categoryId: string | null; label: string; secondaryName: string | null; sortOrder: number; character: CharacterIndexEntry; children: [];
};

export function characterNameOptions(character: Pick<CharacterIndexEntry, "primaryName" | "originalName" | "aliases">, language: CharacterNameLanguage): string[] {
  return [...new Set([language === "zh" ? character.primaryName : character.originalName, ...character.aliases.filter((alias) => alias.language === language).map((alias) => alias.name)])];
}
export function characterMembershipNames(character: CharacterIndexEntry, membership?: Pick<CharacterMembership, "displayName" | "originalName">): CharacterNameSelection {
  return { characterId: character.id, displayName: membership?.displayName ?? character.primaryName, originalName: membership?.originalName ?? character.originalName };
}
export function sortCharacterNodes<T extends { id: string; sortOrder: number }>(nodes: T[]): T[] {
  return [...nodes].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}
export function characterNodeDescendants(categories: CharacterCategory[], id: string): Set<string> {
  const children = groupBy(categories, (category) => category.parentId);
  const result = new Set<string>([id]);
  const pending = [id];
  while (pending.length) {
    const parent = pending.pop()!;
    for (const category of children.get(parent) ?? []) if (!result.has(category.id)) {
      result.add(category.id); pending.push(category.id);
    }
  }
  return result;
}
export function characterNodePath(
  categories: readonly Pick<CharacterCategory, "id" | "parentId" | "label" | "originalName">[],
  id: string,
  locale: UiLocale,
): string {
  const map = new Map(categories.map((category) => [category.id, category]));
  const labels: string[] = [];
  const visited = new Set<string>();
  let category = map.get(id);
  while (category && !visited.has(category.id)) {
    visited.add(category.id); labels.unshift(preferredName(locale, category.label, category.originalName));
    category = category.parentId ? map.get(category.parentId) : undefined;
  }
  return labels.join(" / ");
}
export function characterMembershipKey(categoryId: string, characterId: number) {
  return `character:${categoryId}:${characterId}`;
}
function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}
export function buildCharacterBrowseTree(data: CharacterIndexData, query: string, locale: UiLocale, { includeUnclassified = false }: { includeUnclassified?: boolean } = {}) {
  const characters = new Map(data.characters.map((character) => [character.id, character]));
  const children = groupBy(data.categories, (category) => category.parentId);
  const memberships = groupBy(data.memberships, (member) => member.categoryId);
  const terms = characterNameKey(query).split(/\s+/).filter(Boolean);
  const matches = (text: string) => terms.every((term) => characterNameKey(text).includes(term));
  const matched = new Set<number>();
  const collect = (parentId: string | null, context: string, visited: Set<string>): CharacterBrowseNode[] => {
    const result: CharacterBrowseNode[] = [];
    for (const category of children.get(parentId) ?? []) {
      if (visited.has(category.id)) continue;
      const next = `${context} ${category.label} ${category.originalName ?? ""}`;
      visited.add(category.id);
      const nodes = collect(category.id, next, visited);
      visited.delete(category.id);
      if (nodes.length || matches(next)) {
        const { primary, secondary } = namePair(locale, category.label, category.originalName);
        result.push({ ...category, kind: "category", label: primary, secondaryName: secondary, children: nodes });
      }
    }
    for (const member of (parentId === null ? [] : memberships.get(parentId) ?? [])) {
      const character = characters.get(member.characterId);
      if (!character) continue;
      const names = characterMembershipNames(character, member);
      if (!matches(`${context} ${names.displayName} ${names.originalName} ${character.primaryName} ${character.originalName} ${character.aliases.map((alias) => alias.name).join(" ")}`)) continue;
      matched.add(character.id);
      const { primary, secondary } = namePair(locale, names.displayName, names.originalName);
      result.push({ id: characterMembershipKey(member.categoryId, character.id), kind: "character", categoryId: member.categoryId, label: primary, secondaryName: secondary, sortOrder: member.sortOrder, character, children: [] });
    }
    return sortCharacterNodes(result);
  };
  const roots = collect(null, "", new Set());
  if (includeUnclassified) {
    const classified = new Set(data.memberships.map((member) => member.characterId));
    const unclassified: CharacterBrowseNode[] = [];
    data.characters.forEach((character, index) => {
      if (classified.has(character.id) || !matches(`${UNCLASSIFIED_SEARCH_LABELS} ${character.primaryName} ${character.originalName} ${character.aliases.map((alias) => alias.name).join(" ")}`)) return;
      matched.add(character.id);
      const { primary, secondary } = namePair(locale, character.primaryName, character.originalName);
      unclassified.push({ id: character.key, kind: "character", categoryId: null, label: primary, secondaryName: secondary, sortOrder: index, character, children: [] });
    });
    if (unclassified.length) roots.push({ id: UNCLASSIFIED_GROUP_ID, kind: "category", label: translate(locale, "character.uncategorized"), secondaryName: null, sourceUrl: null, sortOrder: Number.MAX_SAFE_INTEGER, children: unclassified });
  }
  return { roots: sortCharacterNodes(roots), matchCount: matched.size };
}
