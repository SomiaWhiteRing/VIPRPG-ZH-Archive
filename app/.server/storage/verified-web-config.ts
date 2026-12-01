import type { EasyRpgConfig } from "@/lib/archive/easyrpg-config";

export async function storeVerifiedWebConfig(db: D1Database, hash: string, version: string, config?: EasyRpgConfig) {
  await db.prepare(`INSERT INTO verified_web_configs(manifest_sha256,object_version,config_json)
    VALUES(?,?,?) ON CONFLICT(manifest_sha256) DO UPDATE SET object_version=excluded.object_version,config_json=excluded.config_json`)
    .bind(hash, version, JSON.stringify(config ?? null)).run();
}
