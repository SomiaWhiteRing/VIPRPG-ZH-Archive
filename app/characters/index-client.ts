import type { CharacterIndexData } from "@/lib/character-index";

export type PublicIndex = { stamp: string | null; data: CharacterIndexData };
const key = "viprpg:character-index:v1";

export function savedIndex(): PublicIndex | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function rememberIndex({ stamp, data }: PublicIndex) {
  if (!stamp || !data) return;
  try { sessionStorage.setItem(key, JSON.stringify({ stamp, data })); }
  catch { /* Storage is optional. The next navigation can send a full index. */ }
}

export function readInitialIndex(): PublicIndex {
  const script = document.getElementById("character-index")!;
  const index = JSON.parse(script.textContent!) as PublicIndex;
  rememberIndex(index);
  return index;
}
