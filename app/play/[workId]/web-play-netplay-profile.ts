import type { NativePlayerResources } from "@/lib/browser/android-local";
import { requestOk } from "@/lib/ui/api-response";
import type { readGamePackages } from "./web-play-opfs";
import type { WebPlayNetplay } from "./web-play-types";

// Compatibility for packages that switch mounted databases and maps.
// A normal game uses its endpoint and optional space table unchanged.
export async function prepareNetplayProfile(
  packages: Awaited<ReturnType<typeof readGamePackages>>, nativeResources: NativePlayerResources | undefined,
  netplay: WebPlayNetplay, signal: AbortSignal,
) {
  const indexPack = packages.find(pack => pack.metadata.files.some(file => file.filename.toLowerCase() === "/rules110/files.ini"));
  const legacyIndex = indexPack?.metadata.files.find(file => file.filename.toLowerCase() === "/rules110/files.ini");
  const rulesPack = packages.find(pack => pack.metadata.files.some(file => file.filename.toLowerCase() === "/gyokurorules.ini"));
  const rulesFile = rulesPack?.metadata.files.find(file => file.filename.toLowerCase() === "/gyokurorules.ini");
  const nativeRules = (netplay.netplaySpaces || netplay.gyokuroLegacyEndpoint)
    ? nativeResources?.files.find(file => file.filename.toLowerCase() === "gyokurorules.ini") : undefined;
  const rulesIni = rulesPack && rulesFile ? await rulesPack.blob.slice(rulesFile.start, rulesFile.end).text()
    : nativeResources && nativeRules
      ? await (await requestOk(`${nativeResources.url}?start=${nativeRules.start}&size=${nativeRules.end - nativeRules.start}`,
        { signal })).text() : undefined;
  let recordingMaps: Record<number, number> | undefined;
  let mainRuleset: string | undefined;
  if (rulesIni) {
    mainRuleset = rulesIni.match(/^Main=(\d+\.\d+\.\d+)\r?$/m)?.[1];
    recordingMaps = Object.fromEntries([...rulesIni.matchAll(/^(\d+)=(\d+)\r?$/gm)].map(([, map, stage]) => [Number(map), Number(stage)]));
  }
  return async (legacy: boolean) => {
    let mounted = packages;
    if (legacy && indexPack && legacyIndex) {
      const index = await indexPack.blob.slice(legacyIndex.start, legacyIndex.end).text();
      const paths = new Map(packages.flatMap(pack => pack.metadata.files.map(file => [file.filename.toLowerCase(), { pack, file }] as const)));
      mounted = packages.map(pack => ({ blob: pack.blob, metadata: { files: [] } }));
      const mounts = new Map(packages.map((pack, index) => [pack, mounted[index]]));
      for (const name of index.trimEnd().split("\n")) {
        const path = "/" + name.toLowerCase();
        const replacement = path === "/rpg_rt.ldb" ? "/database.ldb" : path;
        const entry = paths.get("/rules110" + replacement) ?? paths.get(path);
        // The installer omits platform files that aren't used by Web.
        if (entry) mounts.get(entry.pack)!.metadata.files.push({ ...entry.file, filename: "/" + name });
      }
    }
    const netplayEndpoint = legacy ? netplay.gyokuroLegacyEndpoint
      : !netplay.netplaySpaces && (legacyIndex || rulesIni) && !netplay.gyokuroLegacyEndpoint ? undefined : netplay.netplayEndpoint;
    const spaces = netplay.netplaySpaces ?? (rulesIni && netplay.gyokuroLegacyEndpoint
      ? { "1.2.0": netplayEndpoint, "1.1.0": netplay.gyokuroLegacyEndpoint } : undefined);
    return {
      mounted, spaces, recordingMaps,
      endpoint: !netplay.netplaySpaces && mainRuleset === "1.1.0" ? netplay.gyokuroLegacyEndpoint : netplayEndpoint,
      switchEvent: legacyIndex && netplay.gyokuroLegacyEndpoint ? "gyokuro-switch" : undefined,
      lobby: ["--new-game", "--start-map-id", legacy ? "19" : "22", "--start-position", "0", "14"],
    };
  };
}
