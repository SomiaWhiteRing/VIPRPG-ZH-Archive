import { storeVerifiedWebConfig } from "../storage/verified-web-config";
import type { AppRuntime } from "@/app/.server/runtime";
import { getArchiveNetplayEndpoint, type ArchiveDownloadRecord } from "@/app/.server/db/archive-downloads";
import { parseVerifiedManifest, resolveWebPlayRevision } from "../storage/web-play-revision";
import { getD1 } from "../db/d1";
import { getArchiveBucket } from "@/app/.server/storage/archive-bucket";
import { manifestKey } from "@/lib/archive/object-keys";
import type { ArchiveManifest } from "@/lib/archive/manifest";
import { parseEasyRpgConfig } from "@/lib/archive/easyrpg-config";
import type { WebPlayMetadata } from "@/app/play/[workId]/web-play-types";
import { downloadZipBuilderVersion } from "@/lib/archive/download";
import {
  buildWebPlayDownloadUrl, buildWebPlayKey, easyRpgRuntimeBasePath,
  easyRpgRuntimeAssetBasePath, easyRpgRuntimeVersion, webPlayInstallerVersion,
} from "@/lib/archive/web-play";

export async function readWebPlayMetadata(runtime: AppRuntime, record: ArchiveDownloadRecord, revisionAware = true): Promise<WebPlayMetadata> {
  const bucket = getArchiveBucket(runtime);
  const db = getD1(runtime);
  const hash = record.manifestSha256;
  const key = manifestKey(hash);
  const [stored, head] = await Promise.all([
    db.prepare("SELECT object_version,config_json FROM verified_web_configs WHERE manifest_sha256=?")
      .bind(hash).first<{ object_version: string; config_json: string }>(),
    bucket.head(key),
  ]);
  if (!head) throw new Error(`Missing manifest object: ${hash}`);
  let manifest: ArchiveManifest | undefined;
  let easyRpg;
  if (stored && stored.object_version === head.version) {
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
  const revision = await resolveWebPlayRevision(db, bucket, record.id,
    record.manifestSha256, record.previousManifest, record.webPlayRevision, manifest);
  const aliases = revisionAware && (record.previousManifest || record.webPlayRevision) ? (await db.prepare(
    "SELECT manifest_sha256 FROM archive_web_play_revisions WHERE archive_version_id=? AND web_play_revision=? AND manifest_sha256<>?"
  ).bind(record.id, revision, revision).all<{ manifest_sha256: string }>()).results.map(row => row.manifest_sha256) : [];
  return {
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
    netplayEndpoint: easyRpg?.netplay ? await getArchiveNetplayEndpoint(runtime, record) : undefined,
  };
}
