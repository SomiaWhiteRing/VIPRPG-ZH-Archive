/** Desktop ZIPs use Kai. Only replacements count as excluded source files. */
export type SharedPlayerReplacement =
  | { path: string; size: number; added?: never }
  | { path: "Player.exe"; size: 0; added: true };

export function isSharedPlayerPath(path: string): boolean {
  return path.toLowerCase() === "player.exe";
}
