import { storeVerifiedWebConfig } from "../storage/verified-web-config";
import type { AppRuntime } from "@/app/.server/runtime";
import { getArchiveNetplayEndpoint, type ArchiveDownloadRecord } from "@/app/.server/db/archive-downloads";
import { getWorkNetplayBindings } from "@/app/.server/db/netplay-spaces";
import { parseVerifiedManifest, resolveWebPlayRevision } from "../storage/web-play-revision";
import { getD1 } from "../db/d1";
import { getArchiveBucket } from "@/app/.server/storage/archive-bucket";
import { manifestKey } from "@/lib/archive/object-keys";
import type { ArchiveManifest } from "@/lib/archive/manifest";
import { parseEasyRpgConfig, type EasyRpgConfig } from "@/lib/archive/easyrpg-config";
import type { WebPlayMetadata, WebPlayNetplay } from "@/app/play/[workId]/web-play-types";
import { downloadZipBuilderVersion } from "@/lib/archive/download";
import {
  buildWebPlayDownloadUrl, buildWebPlayKey, easyRpgRuntimeBasePath,
  easyRpgRuntimeAssetBasePath, easyRpgRuntimeVersion, webPlayInstallerVersion,
} from "@/lib/archive/web-play";

async function readWebPlayConfig(runtime: AppRuntime, record: ArchiveDownloadRecord) {
  const bucket = getArchiveBucket(runtime);
  const db = getD1(runtime);
  const hash = record.manifestSha256;
  const key = manifestKey(hash);
  const stored = await db.prepare("SELECT config_json FROM verified_web_configs WHERE manifest_sha256=?")
    .bind(hash).first<{ config_json: string }>();
  let manifest: ArchiveManifest | undefined;
  let easyRpg;
  if (stored) {
    const config = JSON.parse(stored.config_json);
    easyRpg = config === null ? undefined : parseEasyRpgConfig(config);
  } else {
    const object = await bucket.get(key);
    if (!object) throw new Error(`Missing manifest object: ${hash}`);
    manifest = await parseVerifiedManifest(object, hash);
    const config = manifest.archiveVersion.easyRpg;
    easyRpg = config === undefined ? undefined : parseEasyRpgConfig(config);
    await storeVerifiedWebConfig(db, hash, object.version, easyRpg);
  }
  return { easyRpg, manifest };
}

export async function readToyNetplay(runtime: AppRuntime, record: ArchiveDownloadRecord,
  identity: Parameters<typeof getArchiveNetplayEndpoint>[3]) {
  const { easyRpg } = await readWebPlayConfig(runtime, record);
  return readWebPlayNetplay(runtime, record, easyRpg, true, true, identity);
}

export async function readWebPlayMetadata(runtime: AppRuntime, record: ArchiveDownloadRecord, revisionAware = true): Promise<WebPlayMetadata> {
  const bucket = getArchiveBucket(runtime);
  const db = getD1(runtime);
  const { easyRpg, manifest } = await readWebPlayConfig(runtime, record);
  const revision = await resolveWebPlayRevision(db, bucket, record.id,
    record.manifestSha256, record.previousManifest, record.webPlayRevision, manifest);
  const aliases = revisionAware && (record.previousManifest || record.webPlayRevision) ? (await db.prepare(
    "SELECT manifest_sha256 FROM archive_web_play_revisions WHERE archive_version_id=? AND web_play_revision=? AND manifest_sha256<>?"
  ).bind(record.id, revision, revision).all<{ manifest_sha256: string }>()).results.map(row => row.manifest_sha256) : [];
  return {
    ...await readWebPlayNetplay(runtime, record, easyRpg),
    ok: true, archiveVersionId: record.id, workId: record.workId,
    title: record.workChineseTitle || record.workOriginalTitle,
    originalTitle: record.workOriginalTitle, chineseTitle: record.workChineseTitle,
    coverBlobSha256: record.workCoverBlobSha256,
    manifestSha256: record.manifestSha256, downloadZipBuilderVersion, webPlayInstallerVersion,
    easyRpgRuntimeVersion, runtimeBasePath: easyRpgRuntimeBasePath,
    runtimeAssetBasePath: easyRpgRuntimeAssetBasePath(runtime.origin),
    webPlayRevision: revision,
    ...(aliases.length ? { equivalentManifests: aliases } : {}),
    playKey: buildWebPlayKey({ archiveVersionId: record.id, manifestSha256: revisionAware ? revision : record.manifestSha256 }),
    downloadUrl: buildWebPlayDownloadUrl(record.id, record.previousManifest || record.webPlayRevision ? record.manifestSha256 : null),
    totalFiles: record.totalFiles, totalSizeBytes: record.totalSizeBytes,
    installTotalFiles: record.installTotalFiles, installTotalSizeBytes: record.installTotalSizeBytes,
    estimatedR2GetCount: record.estimatedR2GetCount, engineFamily: record.engineFamily, easyRpg,
  };
}

export async function readWebPlayNetplay(runtime: AppRuntime, record: ArchiveDownloadRecord, easyRpg: EasyRpgConfig | undefined,
  supportsExternal = true, includeSpaces = true, identity?: Parameters<typeof getArchiveNetplayEndpoint>[3]): Promise<WebPlayNetplay> {
  let gyokuroLegacyEndpoint: string | undefined;
  let netplaySpaces: WebPlayMetadata["netplaySpaces"];
  if (easyRpg?.netplaySlots) {
    const keys = new Set(easyRpg.netplaySlots.map(slot => slot.key));
    const entries = await Promise.all((await getWorkNetplayBindings(runtime, record.workId))
      .filter(space => keys.has(space.slot_key) && (includeSpaces || space.slot_key === easyRpg.defaultNetplaySlot))
      .map(async space => [space.slot_key, await getArchiveNetplayEndpoint(runtime,
        { ...record, netplaySpaceId: space.id, netplayExternalEndpoint: space.external_endpoint }, supportsExternal, identity, space.slot_key)] as const));
    netplaySpaces = Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry[1] !== undefined));
  } else if (includeSpaces && easyRpg?.netplay && record.netplaySpaceId === Number(runtime.env.GYOKURO_V12_SPACE_ID)) {
    const space = await getD1(runtime).prepare("SELECT id,external_endpoint FROM netplay_spaces WHERE id=? AND id<>?")
      .bind(Number(runtime.env.GYOKURO_V11_SPACE_ID) || 0, record.netplaySpaceId)
      .first<{ id: number; external_endpoint: string | null }>();
    if (space?.external_endpoint) gyokuroLegacyEndpoint = await getArchiveNetplayEndpoint(runtime,
      { ...record, netplaySpaceId: space.id, netplayExternalEndpoint: space.external_endpoint }, supportsExternal, identity);
  }
  return {
    ...(gyokuroLegacyEndpoint ? { gyokuroLegacyEndpoint } : {}),
    ...(includeSpaces && netplaySpaces ? { netplaySpaces } : {}),
    netplayEndpoint: netplaySpaces ? netplaySpaces[easyRpg?.defaultNetplaySlot ?? ""]
      : easyRpg?.netplay || !includeSpaces ? await getArchiveNetplayEndpoint(runtime, record, supportsExternal, identity) : undefined,
  };
}
