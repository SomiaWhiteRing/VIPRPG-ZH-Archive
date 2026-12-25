// Sprite order in the replay-style atlas. Fighter IDs are the game's IDs.
export const fighters: readonly number[] = [8, 14, 1, 3, 4, 6, 12, 2, 15, 10, 9, 11, 5, 7, 13, 18, 17];

export const gyokuroRulesets = ["1.2.3", "1.2.2", "1.2.1", "1.2.0", "1.1.0", "1.0.0"] as const;
export type GyokuroRuleset = (typeof gyokuroRulesets)[number];
export const mainGyokuroRuleset = gyokuroRulesets[0];
export const fightersV12 = [...fighters, 19];
export function fightersForRuleset(version: GyokuroRuleset) {
  if (version === "1.0.0") return fighters.filter(id => id !== 18);
  return version === "1.1.0" ? fighters : fightersV12;
}

export const scopes = ["all", "mine", "others"] as const;
export type Scope = (typeof scopes)[number];
export type StatsRow = { icon: number; count: number; wins: number };
export type Stats = {
  matches: number;
  earliest: number | null;
  latest: number | null;
  rows: StatsRow[];
};
