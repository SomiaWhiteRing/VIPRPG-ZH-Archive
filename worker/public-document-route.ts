// Only canonical public browsing options can identify a reusable document.
export function publicDocumentRoute(url: URL) {
  const path = url.pathname;
  if (!url.search && ["/", "/explore", "/characters", "/games", "/discussions", "/catalogs", "/creators", "/resources"].includes(path)) return { section: path.slice(1), id: 0 };
  const m = /^\/(games|creators|characters|discussions|play|users)\/([1-9]\d*)(\/works)?$/.exec(path);
  if (!m || (m[3] && m[1] !== "characters") || !Number.isSafeInteger(Number(m[2]))) return null;
  if (url.search) {
    if ((m[1] !== "discussions" && m[1] !== "play") || url.search.length > 150 ||
        url.search !== "?" + url.searchParams.toString()) return null;
    const seen = new Set<string>();
    for (const [name, value] of url.searchParams) {
      if (seen.has(name)) return null;
      seen.add(name);
      if (name === "lang" && ["en", "ja", "zh-Hans"].includes(value)) continue;
      if (m[1] === "play" && name === "tab" && ["comments", "collections"].includes(value)) continue;
      if (m[1] === "discussions" && name === "onlyAuthor" && value === "1") continue;
      if (m[1] === "discussions" && ["page", "floor", "commentPage", "comment"].includes(name) &&
          /^[1-9]\d{0,8}$/.test(value)) continue;
      return null;
    }
  }
  return { section: m[1], id: Number(m[2]) };
}
