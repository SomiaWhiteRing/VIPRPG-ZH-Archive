import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readWebPlayMetadata } from "../app/.server/resources/web-play";
import type { AppRuntime } from "../app/.server/runtime";
import type { ArchiveDownloadRecord } from "../app/.server/db/archive-downloads";
import { detectEasyRpgConfig, easyRpgConfigArguments, type EasyRpgConfig } from "../lib/archive/easyrpg-config";
import { blobKey, manifestKey } from "../lib/archive/object-keys";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const text = (value: string) => new TextEncoder().encode(value);
const maniac = "rpg_maker_2003_maniac", stock = "rpg_maker_2003";

export async function verifyWebPlayManiac() {
  // As in a game shipping its native player separately, EasyRPG sees a 2003
  // database and a codepage but no positive EXE/DLL patch marker.
  const entries: [string, Uint8Array][] = [
    ["RPG_RT.ldb", Uint8Array.of(11, ...text("LcfDataBase"), 22, 5, 10, 2, 0x8f, 0x53, 0, 0)],
    ["RPG_RT.ini", text("[EasyRPG]\nEncoding=932")], ["ultimate_rt_eb.dll", new Uint8Array()],
  ];
  const detected = await detectEasyRpgConfig(entries.map(([path, data]) => ({ path, size: data.length, bytes: async () => data })));
  assert.deepEqual([detected.engine, detected.engineSource, detected.encoding, detected.patches.maniac], ["rpg2k3e", "database", "932", 0]);
  async function play(ini: string | null, family = maniac, options: {
    config?: EasyRpgConfig; cold?: boolean; unreadable?: boolean; corrupt?: boolean;
    manifest?: "missing" | "corrupt" | "throw"; excluded?: boolean;
  } = {}) {
    const config = options.config ?? detected, files = ini === null ? [] : [
      { path: "EasyRPG.INI", sha256: hash(ini), size: text(ini).length, storage: { kind: "blob", blobSha256: hash(ini) } },
    ];
    const manifest = JSON.stringify({ schema: "viprpg-archive.manifest.v1", archiveVersion: { easyRpg: config, ...(options.excluded ? { resourceCleanup: { excluded: [{ path: "easyRPG.ini" }] } } : {}) }, files });
    const sha = hash(manifest), gets: string[] = [], writes: unknown[][] = [];
    const bucket = { async get(key: string) {
      gets.push(key);
      if (key === manifestKey(sha) && options.manifest === "throw") throw new Error("R2 unavailable");
      const data = key === manifestKey(sha) ? (options.manifest === "missing" ? null : options.manifest === "corrupt" ? "{}" : manifest)
        : ini !== null && !options.unreadable && key === blobKey(hash(ini)) ? (options.corrupt ? "X".repeat(ini.length) : ini) : null;
      return data === null ? null : { version: "immutable", size: text(data).length,
        text: async () => data, arrayBuffer: async () => text(data).buffer };
    }};
    const db = { prepare: () => ({ bind: (...args: unknown[]) => ({ run: () => { writes.push(args); } }) }) };
    const runtime = { env: { ARCHIVE_BUCKET: bucket, DB: db }, origin: "http://localhost" } as unknown as AppRuntime;
    const record: ArchiveDownloadRecord = {
      configJson: options.cold ? null : JSON.stringify(config), bindings: [], id: 4, netplayCapable: false, netplaySpaceId: null,
      netplayExternalEndpoint: null, manifestSha256: sha, previousManifest: null, webPlayRevision: null, packerVersion: "test",
      totalFiles: files.length, installTotalFiles: files.length, totalSizeBytes: 0, installTotalSizeBytes: 0, estimatedR2GetCount: 0,
      workId: 1, workOriginalTitle: "Fixture", workChineseTitle: null, workCoverBlobSha256: null, engineFamily: family,
    };
    const metadata = await readWebPlayMetadata(runtime, record);
    assert.equal(metadata.manifestSha256, sha);
    assert.equal(metadata.webPlayRevision, sha);
    assert.deepEqual(writes.map(args => JSON.parse(String(args[2]))), options.cold ? [config] : []);
    // Classification belongs to the Work. Even consecutive reads sharing the
    // same bucket, immutable manifest and raw verified config must not leak.
    const other = await readWebPlayMetadata(runtime, { ...record, workId: 2, engineFamily: stock, configJson: JSON.stringify(config) });
    assert.deepEqual(other.easyRpg, config);
    return { config: metadata.easyRpg!, args: easyRpgConfigArguments(metadata.easyRpg!), gets };
  }

  for (const cold of [false, true]) {
    const res = await play(null, maniac, { cold });
    assert.deepEqual(res.config, { ...detected, patches: { ...detected.patches, maniac: 1 } });
    assert.deepEqual(res.args.filter(v => v.includes("patch-maniac")), ["--patch-maniac"]);
    assert.equal(res.args[res.args.indexOf("--patch-maniac") + 1], "1");
    assert.equal(res.gets.length, 1);
  }
  for (const ini of ["[Patch]\r\nManiac=0\r\n", "[Patch]\nKeyPatch=no", "[pAtCh]\nMaNiAc: 0", "[Patch]\nUnknownOption=1", "[ Patch]\nManiac=0"]) {
    assert((await play(ini)).args.includes("--no-patch-maniac"));
  }
  for (const ini of ["[Game]\nEngine=2003e", "; Maniac=0\n[Other]\nManiac=0", ""]) {
    assert.equal((await play(ini)).config.patches.maniac, 1);
  }
  for (const ini of ["[Patch\nManiac=0\n", "[Patch]\nManiac", "[P\x00atch]\nManiac=0", "[\0P\0a\0t\0c\0h\0]\0\n\0M\0a\0n\0i\0a\0c\0=\x000",
      "[Game]\nEngine=2003e\n [Patch]\nManiac=0", "[Game]\nTitle=x\r[Patch]\rManiac=0"]) {
    assert.equal((await play(ini)).config.patches.maniac, 0);
  }
  for (const manifest of ["missing", "corrupt", "throw"] as const) {
    assert.equal((await play(null, maniac, { manifest })).config.patches.maniac, 0);
    await assert.rejects(play(null, maniac, { manifest, cold: true }));
  }
  assert.equal((await play(null, maniac, { excluded: true })).config.patches.maniac, 0);
  for (const opts of [{ unreadable: true }, { corrupt: true }]) {
    assert.equal((await play("[Patch]\nManiac=0", maniac, opts)).config.patches.maniac, 0);
  }
  const positive = { ...detected, patches: { ...detected.patches, maniac: 231001 } };
  for (const [family, config] of [[stock, detected], [maniac, positive], [maniac, { ...detected, engine: "rpg2k" }]] as const) {
    const res = await play(null, family, { config });
    assert.deepEqual(res.config, config);
    assert.deepEqual(res.gets, []);
  }
}
