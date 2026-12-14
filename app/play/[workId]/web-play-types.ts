import type { EasyRpgConfig } from "@/lib/archive/easyrpg-config";
import type { InstallMeasurement } from "@/lib/analytics";
import type { MessageKey } from "@/lib/i18n/core";

export type WebPlayNetplay = {
  netplayEndpoint?: string;
  netplaySpaces?: Record<string, string>;
  gyokuroLegacyEndpoint?: string;
};

export type WebPlayMetadata = WebPlayNetplay & {
  easyRpg?: EasyRpgConfig;
  ok: true;
  archiveVersionId: number;
  workId: number;
  title: string;
  originalTitle: string;
  chineseTitle: string | null;
  coverBlobSha256: string | null;
  manifestSha256: string;
  webPlayRevision?: string;
  equivalentManifests?: string[];
  downloadZipBuilderVersion: string;
  webPlayInstallerVersion: string;
  easyRpgRuntimeVersion: string;
  runtimeBasePath: string;
  runtimeAssetBasePath?: string;
  playKey: string;
  downloadUrl: string;
  totalFiles: number;
  totalSizeBytes: number;
  installTotalFiles: number;
  installTotalSizeBytes: number;
  estimatedR2GetCount: number;
  engineFamily: string;
};

export type WebPlayInstallStatus =
  | "created"
  | "installing"
  | "ready"
  | "failed"
  | "deleted";

export type WebPlayInstallErrorMessage = {
  key: MessageKey;
  values?: Record<string, string | number>;
};

export type WebPlayInstallPhase =
  | "metadata"
  | "requesting_storage"
  | "downloading_zip"
  | "extracting_zip"
  | "writing_index"
  | "ready";

export type WebPlayInstallation = {
  easyRpg?: EasyRpgConfig;
  playKey: string;
  workId?: number;
  archiveVersionId: number;
  manifestSha256: string;
  webPlayRevision?: string;
  webPlayInstallerVersion: string;
  title: string;
  originalTitle?: string;
  engineFamily?: string;
  /** Absent only on pre-existing OPFS installations, in ordinary browsers. */
  storageKind?: WebPlayStorageKind;
  coverBlobSha256?: string | null;
  status: WebPlayInstallStatus;
  phase: WebPlayInstallPhase;
  createdAt: string;
  updatedAt: string;
  readyAt: string | null;
  lastPlayedAt: string | null;
  totalFiles: number;
  totalSizeBytes: number;
  downloadedBytes: number;
  downloadBytesTotal: number;
  installedFiles: number;
  installedBytes: number;
  downloadFilesTotal?: number;
  downloadedFiles?: number;
  reusedFiles?: number;
  reusedBytes?: number;
  currentPath: string | null;
  persistedStorage: boolean | null;
  storageQuotaBytes: number | null;
  storageUsageBytes: number | null;
  error: string | null;
  errorMessage?: WebPlayInstallErrorMessage;
};

export type WebPlayStorageKind = "browser-bucket" | "browser-opfs";

export type WebPlayStorageSnapshot = {
  persistedStorage: boolean | null;
  storageQuotaBytes: number | null;
  storageUsageBytes: number | null;
};

export type WebPlayFileRecord = {
  id: string;
  playKey: string;
  path: string;
  size: number;
  updatedAt: string;
};

export type WebPlayInstallWorkerInput =
  | { type: "preview"; metadata: WebPlayMetadata }
  | {
      type: "install";
      metadata: WebPlayMetadata;
      storageKind: WebPlayStorageKind;
      storageSnapshot?: WebPlayStorageSnapshot;
      analyticsEnabled?: boolean;
    }
  | {
      type: "cancel";
      playKey: string;
    };

export type WebPlayInstallWorkerOutput =
  | { type: "install-measurement"; measurement: InstallMeasurement }
  | { type: "install-finished" }
  | { type: "install-rejected"; message: string; errorMessage?: WebPlayInstallErrorMessage }
  | {
      type: "installation";
      installation: WebPlayInstallation;
    }
  | {
      type: "log";
      playKey: string;
      level: "info" | "warning" | "error";
      message: string;
      errorMessage?: WebPlayInstallErrorMessage;
      reasonMessage?: WebPlayInstallErrorMessage;
    };
