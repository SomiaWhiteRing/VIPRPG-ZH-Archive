// Adapters for the historical two-space deployment and the v1 search UI.
export function historicalSpace(env: CloudflareEnv, id: number | null, requested: unknown) {
  const classicSpace = Number(env.GYOKURO_V11_SPACE_ID);
  const newSpace = Number(env.GYOKURO_V12_SPACE_ID);
  const legacyRelated = id === newSpace ? classicSpace
    : id === classicSpace ? newSpace : 0;
  const version = (legacyRelated && !(requested === "all" && id === newSpace)
      ? requested === "1.2.0" ? "1.2.0" : "1.1.0" : undefined);
  return {related: legacyRelated, version};
}

export function readReplayFilter(filter: unknown, scope: unknown, favorites: unknown, keys: string[], ruleset?: string) {
  let fighters: number[] | undefined;
  let bySeat = false;
  let version = ruleset;
  if (filter !== undefined) {
    if (!filter || typeof filter !== "object" || scope === undefined ||
        !("fighters" in filter) || !Array.isArray(filter.fighters) || filter.fighters.length > 2) {
      return;
    }
    if ("bySeat" in filter) {
      if (filter.bySeat !== true || scope !== "mine" || favorites === true || filter.fighters.length !== 2)
        return;
      bySeat = true;
    }
    if (!filter.fighters.every(id => Number.isInteger(id) && id >= (bySeat ? 0 : 1) && id <= 19 && id !== 16))
      return;
    fighters = bySeat ? filter.fighters : [...filter.fighters].sort((a, b) => a - b);
    if ("version" in filter) {
      if (typeof filter.version !== "string" || !keys.includes(filter.version) || (ruleset && ruleset !== filter.version)) {
        return;
      }
      version = filter.version;
    }
  }
  return {fighters, bySeat, version};
}

export function matchupSql(fighters: number[] | undefined, bySeat: boolean) {
  const firstFighter = "json_extract(m.start_json,'$.fighters[0]')";
  const secondFighter = "json_extract(m.start_json,'$.fighters[1]')";
  // Match the viewerSeat projection, including when the viewer occupied seat 2.
  return bySeat
    ? `AND (?10=0 OR (CASE WHEN a.user_id=?1 THEN ${firstFighter} ELSE ${secondFighter} END)=?10)
       AND (?11=0 OR (CASE WHEN a.user_id=?1 THEN ${secondFighter} ELSE ${firstFighter} END)=?11)`
    : fighters?.length === 2
      ? `AND ((${firstFighter}=?10 AND ${secondFighter}=?11) OR (${firstFighter}=?11 AND ${secondFighter}=?10))`
      : fighters?.length ? `AND ?10 IN (${firstFighter},${secondFighter})` : "";
}
