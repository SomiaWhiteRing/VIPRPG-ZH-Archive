import { permitsAutomaticEasyRpgPatches, type EasyRpgConfig } from "@/lib/archive/easyrpg-config";
import type { ArchiveManifest } from "@/lib/archive/manifest";
import { blobKey } from "@/lib/archive/object-keys";
import { sha256Hex } from "@/lib/sha256";
import { loadManifest } from "./web-play-revision";

export async function storeVerifiedWebConfig(db: D1Database, hash: string, version: string, config?: EasyRpgConfig) {
  await db.prepare(`INSERT INTO verified_web_configs(manifest_sha256,object_version,config_json)
    VALUES(?,?,?) ON CONFLICT(manifest_sha256) DO UPDATE SET object_version=excluded.object_version,config_json=excluded.config_json`)
    .bind(hash, version, JSON.stringify(config ?? null)).run();
}

// Cache only source evidence, not effective config: the same immutable archive
// can be linked to different Works. No D1/R2 writes or install-key changes.
const patchProfiles = new WeakMap<R2Bucket, Map<string, boolean>>();
async function permitsAutomaticPatch(bucket: R2Bucket, hash: string, manifest?: ArchiveManifest): Promise<boolean> {
  const cached = patchProfiles.get(bucket)?.get(hash);
  if (cached !== undefined) return cached;
  const archive = manifest ?? await loadManifest(bucket, hash);
  const isIni = (file: { path: string }) => file.path.toLowerCase() === "easyrpg.ini";
  const inis = archive.files.filter(isIni);
  if (inis.length > 1 || archive.archiveVersion.resourceCleanup?.excluded.some(isIni)) return false;
  const ini = inis[0];

  let automatic = true;
  if (ini) {
    // The upload file policy stores root EasyRPG.ini as a blob. If a legacy
    // manifest does not provide the same verifiable bytes, retain its zero.
    if (ini.size > 1024 ** 2 || ini.storage.kind !== "blob" || ini.storage.blobSha256 !== ini.sha256) return false;
    const object = await bucket.get(blobKey(ini.sha256));
    if (!object || object.size !== ini.size) return false;
    const bytes = await object.arrayBuffer();
    if (bytes.byteLength !== ini.size || await sha256Hex(bytes) !== ini.sha256) return false;
    automatic = permitsAutomaticEasyRpgPatches(new Uint8Array(bytes));
  }

  let cache = patchProfiles.get(bucket);
  if (!cache) patchProfiles.set(bucket, cache = new Map());
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(hash, automatic);
  return automatic;
}

export async function webPlayEasyRpgConfig(bucket: R2Bucket, hash: string, family: string,
  detected: EasyRpgConfig | undefined, manifest?: ArchiveManifest): Promise<EasyRpgConfig | undefined> {
  if (family !== "rpg_maker_2003_maniac" || !detected || detected.patches.maniac !== 0 ||
      !detected.engine?.startsWith("rpg2k3")) return detected;
  try {
    if (!await permitsAutomaticPatch(bucket, hash, manifest)) return detected;
  } catch {
    // A previously verified config is still usable when optional evidence is
    // unavailable. This does not relax the mandatory cold manifest check.
    return detected;
  }
  return { ...detected, patches: { ...detected.patches, maniac: 1 } };
}
