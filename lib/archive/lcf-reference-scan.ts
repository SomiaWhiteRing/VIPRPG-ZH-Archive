import type { NumberOwner } from "./maniac-number-flow";
import { additionalFields, ManiacResourceReferences } from "./maniac-resource-references";
import schema from "./lcf-scan-schema.json";

export type ResourceFile = { path: string; size: number; sha256: string };
export type ReferenceObserver = (bytes: Uint8Array, source: string, kind: string, id: number, parameters?: number[]) => void;
export type ResourceReferenceReport = {
  status: "no_candidates" | "analyzed" | "preserved";
  candidateCount: number;
  excluded: ResourceFile[];
  protectedDirectories: string[];
  reasons: string[];
};

const structures: Record<string, Record<string, string>> = schema.structs;
const commandNames: Record<string, string> = schema.commands;
const decoders = ["utf-8", "shift_jis", "gb18030", "big5", "euc-kr", "windows-1252"]
  .map((encoding) => new TextDecoder(encoding, { fatal: true }));
// Keep the shared scan budget high enough for large archives while retaining a
// finite guard against malformed data causing unbounded work.
const ANALYSIS_STEP_LIMIT = 20_000_000;
const normalize = (value: string) => value.replaceAll("\\", "/").normalize("NFC").toLowerCase();
const stem = (path: string) => normalize(path).split("/").at(-1)!.replace(/\.[^.]*$/, "");
const mapPath = (id: number) => `map${String(id).padStart(4, "0")}.lmu`;
type MapInfo = { type: number; parent: number; hasAreaRect: boolean };

export function mayUseDynamicPictureName(parameters: readonly number[]): boolean {
  if (parameters[0] >= 50000) return true;
  if (parameters.length <= 16) return false;
  // RPG Maker 2003 1.12 adds display options through parameter 29.
  // Parameter 19 enables filename substitution; 17 beyond 0/1 may contain
  // Maniac string-variable flags. Unknown layouts remain conservative.
  return parameters.length !== 30 || ![0, 1].includes(parameters[17]) || parameters[19] !== 0;
}

/** Small, read-only LCF visitor. All strings count as references, including editor
 * defaults and unreachable events. Unknown structure/commands disable pruning.
 * The caller defines the candidate scope. Production uses standard engine media.
 */
export class LcfReferenceScan {
  private readonly candidates: ResourceFile[];
  private readonly names = new Map<string, ResourceFile[]>();
  private readonly referenced = new Set<string>();
  private readonly protectedDirs = new Set<string>();
  private readonly reasons = new Set<string>();
  private readonly seenCore = new Set<string>();
  private readonly mapInfos = new Map<number, MapInfo>();
  private readonly commentScriptPatches = new Set<string>();
  private readonly maniac?: ManiacResourceReferences;
  private readonly hasEasyIni: boolean;
  private readonly knownManiac: boolean;
  private readonly stockModePossible: boolean;
  private hasManiacCommands = false;
  private readonly maniacReasons = new Set<string>();
  private unboundedManiac = "";
  private checkedEasyIni = false;
  private steps = 0;
  private totalBytes = 0;
  private currentPath = "";
  private fileHasV150Input = false;
  private foundV150Input = false;
  private fileHasPartyRoom = false;
  private foundPartyRoom = false;

  constructor(private readonly files: readonly ResourceFile[], isCandidate: (file: ResourceFile) => boolean,
    private readonly observe?: ReferenceObserver, detectedManiac?: boolean,
    private readonly partyBudget?: PartyScanBudget) {
    const paths = new Set(files.map(file => normalize(file.path)));
    this.hasEasyIni = paths.has("easyrpg.ini");
    this.knownManiac = detectedManiac !== undefined && (detectedManiac || paths.has("accord.dll"));
    this.stockModePossible = !detectedManiac;
    if (detectedManiac !== undefined) {
      this.maniac = new ManiacResourceReferences(bytes => this.string(bytes),
        reason => { if (this.maniacReasons.size < 20) this.maniacReasons.add(reason); },
        reason => { this.unboundedManiac ||= reason; }, decoders, files.some(file => /\.po$/i.test(file.path)));
    }
    this.candidates = files.filter(isCandidate);
    for (const file of this.candidates) {
      const base = stem(file.path);
      const name = this.maniac ? base.normalize("NFKC") : base;
      this.maniac?.strings.indexCandidate(name);
      const bucket = this.names.get(name);
      if (bucket) bucket.push(file);
      else this.names.set(name, [file]);
    }
    if (!this.candidates.length && !observe) return;
    for (const file of files) {
      const path = normalize(file.path);
      if (path === "dynloader.dll") this.commentScriptPatches.add("dynrpg");
      if (path === "destiny.dll") this.commentScriptPatches.add("destiny");
      if (this.knownManiac && path === "easyrpg.ini") this.commentScriptPatches.add("easyrpg");
      // Stock RPG2000/2003 runtime libraries are not arbitrary resource loaders.
      // Only accept their root paths; other plugins may load any path.
      if ((path.endsWith(".dll") && path !== "harmony.dll" && path !== "ultimate_rt_eb.dll" && !(this.knownManiac && path === "accord.dll")) ||
          (/(?:^|\/)(?:dynrpg|easyrpg)\.ini$/.test(path) && path !== "easyrpg.ini") ||
          /\.(?:script|lua|js)$/.test(path)) {
        this.protect("*", `存在未分析的扩展：${file.path}`);
      }
    }
  }

  get hasRpg2kV150Input(): boolean {
    return this.foundV150Input && this.seenCore.has("rpg_rt.ldb");
  }

  get hasPartyRoom(): boolean {
    return this.foundPartyRoom;
  }

  get needsScan(): boolean {
    if (this.steps > ANALYSIS_STEP_LIMIT || this.totalBytes > 256 * 1024 * 1024) return false;
    // Protection prevents pruning; read-only observers can still collect known
    // static references for RTP restoration within the same analysis budgets.
    return Boolean(this.observe) || (this.candidates.length > 0 && (this.knownManiac || !this.protectedDirs.has("*")));
  }

  // A per-entry verdict is usable only after validating the entire map or
  // database. Undefined means this pass skipped it or could not finish.
  consume(path: string, bytes: Uint8Array): boolean | undefined {
    if (!this.needsScan) return;
    const key = normalize(path);
    if (key === "easyrpg.ini") {
      this.checkedEasyIni = true;
      const text = new TextDecoder("windows-1252").decode(bytes).replace(/^ï»¿/, "");
      // A generated engine-only INI enables no extensions. The server sees
      // this file even when it was added after the upload's resource scan.
      if (!this.knownManiac) {
        if (!/^\[Game\]\r?\nEngine=rpg2kv150\r?\n$/.test(text)) {
          this.protect("*", `存在未分析的扩展：${path}`);
        }
        return;
      }
      let section = "";
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\s+;.*$/, "").trim().toLowerCase();
        if (!line || /^[;#]/.test(line)) continue;
        if (section === "[netplay]" && /^enabled\s*=\s*(?:1|true|yes|on)$/.test(line)) { this.maniac?.strings.invalidate(); this.maniac?.numbers.invalidate(); }
        if (/^\[(?:patch|netplay)\]$/.test(line)) section = line;
        else if (!(section === "[patch]" && /^maniac\s*=\s*\d+$/.test(line)) &&
                 !(section === "[netplay]" && /^enabled\s*=\s*(?:[01]|true|false|yes|no|on|off)$/.test(line))) {
          this.protect("*", "EasyRPG.ini 含未分析的扩展设置");
          break;
        }
      }
      return;
    }
    if (!/\.(?:ldb|lmt|lmu)$/.test(key) && key !== "rpg_rt.ini") return;
    this.currentPath = path;
    this.fileHasV150Input = false;
    this.fileHasPartyRoom = false;
    try {
      this.totalBytes += bytes.length;
      if (bytes.length > 64 * 1024 * 1024 || this.totalBytes > 256 * 1024 * 1024) {
        throw new Error("核心文件超过分析大小限制");
      }
      if (this.seenCore.has(key)) throw new Error("核心文件路径冲突");
      this.seenCore.add(key);
      if (key === "rpg_rt.ini") {
        const ini = new TextDecoder("windows-1252").decode(bytes);
        if (this.maniac && /maniac/i.test(ini)) this.hasManiacCommands = true;
        if (/dynrpg|destiny|picpointer|easyrpg_extensions/i.test(ini) || (!this.maniac && /maniac/i.test(ini))) {
          this.protect("*", "配置声明了扩展引擎");
        }
        const encoding = ini.match(/^\s*Encoding\s*=\s*(\S+)/im)?.[1];
        if (encoding && !/^(?:932|936|950|949|1252|65001|utf-8|shift_jis|gbk|gb18030|big5|windows-1252)$/i.test(encoding)) {
          this.protect("*", `未支持的游戏编码：${encoding}`);
        }
        return;
      }
      const reader = new Reader(bytes);
      const magic = new TextDecoder().decode(reader.take(reader.integer()));
      if (key.endsWith(".ldb") && magic === "LcfDataBase") {
        this.structure(reader, "Database", 0, true);
      } else if (key.endsWith(".lmu") && magic === "LcfMapUnit") {
        this.structure(reader, "Map", 0);
      } else if (key.endsWith(".lmt") && magic === "LcfMapTree") {
        this.array(reader, "MapInfo", 0);
        const count = reader.integer();
        if (count > reader.remaining) throw new Error("地图顺序表无效");
        for (let i = 0; i < count; i++) reader.integer();
        reader.integer();
        this.structure(reader, "Start", 0);
      } else {
        throw new Error("不支持的核心文件格式");
      }
      if (reader.remaining) throw new Error("核心文件存在未解析数据");
      if (/^(?:rpg_rt\.ldb|map\d{4}\.lmu)$/.test(key)) {
        this.foundV150Input ||= this.fileHasV150Input;
        this.foundPartyRoom ||= this.fileHasPartyRoom;
        return this.fileHasPartyRoom;
      }
    } catch (error) {
      this.protect("*", `${path}：${error instanceof Error ? error.message : "分析失败"}`);
    }
  }

  finish(): ResourceReferenceReport {
    // EXE-less projects can declare the dialect only in a later map. Accumulate
    // both interpretations and apply the Maniac effects independent of file order.
    const maniac = this.knownManiac || this.hasManiacCommands ? this.maniac : undefined;
    maniac?.finish();
    if (maniac && this.unboundedManiac) this.protect("*", this.unboundedManiac);
    if (maniac) for (const reason of this.maniacReasons) if (this.reasons.size < 20) this.reasons.add(reason);
    if (this.hasEasyIni && !this.checkedEasyIni) this.protect("*", "EasyRPG.ini 未完整分析");
    if (this.needsScan) {
      for (const required of ["rpg_rt.ldb", "rpg_rt.lmt"]) {
        if (!this.seenCore.has(required)) this.protect("*", `缺少核心文件：${required}`);
      }
      for (const file of this.files) {
        if ((/\.(?:ldb|lmt|lmu)$/i.test(file.path) || normalize(file.path) === "rpg_rt.ini") && !this.seenCore.has(normalize(file.path))) {
          this.protect("*", `核心文件未完整分析：${file.path}`);
        }
      }
      for (const [id, info] of this.mapInfos) {
        // Standard areas have type 2. Some games encode their area nodes as
        // type 0: accept only a valid rectangle attached to a scanned real map.
        // Names such as AREA0472 alone are not evidence that a map is optional.
        const isArea = (info.type === 2 || info.type === 0) && info.hasAreaRect &&
          info.parent > 0 && info.parent !== id && this.mapInfos.get(info.parent)?.type === 1 &&
          this.seenCore.has(mapPath(info.parent));
        if (isArea) continue;
        const path = mapPath(id);
        // Missing map files are advisory: prune against the files actually
        // supplied. Existing but unscanned files are still protected above.
        if (id > 0 && !this.seenCore.has(path) && this.reasons.size < 20) {
          this.reasons.add(`地图树中的地图未分析：${path}`);
        }
      }
    }
    return {
      status: !this.candidates.length ? "no_candidates" : this.protectedDirs.has("*") ? "preserved" : "analyzed",
      candidateCount: this.candidates.length,
      excluded: this.candidates.filter((file) => !this.protectedDirs.has("*") &&
        !this.protectedDirs.has(normalize(file.path).split("/")[0]) && !this.referenced.has(file.path) &&
        !maniac?.keeps(normalize(file.path)))
        .map(({ path, size, sha256 }) => ({ path, size, sha256 })).sort((a, b) => a.path.localeCompare(b.path)),
      protectedDirectories: [...this.protectedDirs].sort(), reasons: [...this.reasons].sort(),
    };
  }

  private protect(directory: string, reason: string): void {
    this.protectedDirs.add(directory);
    if (this.reasons.size < 20) this.reasons.add(reason);
  }

  private string(bytes: Uint8Array): void {
    if (!bytes.length) return;
    if (bytes.length > 1024 * 1024) throw new Error("字符串超过分析大小限制");
    if (this.partyBudget) return;
    const decoded = new Set<string>();
    for (const decoder of decoders) {
      let value: string;
      try { value = decoder.decode(bytes); } catch { continue; }
      if (decoded.has(value)) continue;
      decoded.add(value);
      const leaf = normalize(value).split("/").at(-1)!;
      const base = this.maniac ? leaf.normalize("NFKC") : leaf;
      for (const name of [base, base.replace(/\.[^.]*$/, "")]) {
        for (const file of this.names.get(name) ?? []) this.referenced.add(file.path);
        // All candidates in this bucket are now protected. Across the whole
        // scan each candidate is visited once, even with repeated references.
        this.names.delete(name);
      }
    }
  }

  private tick(depth: number): void {
    this.partyBudget?.charge(1);
    if (++this.steps > ANALYSIS_STEP_LIMIT || depth > 32) throw new Error("超过分析复杂度限制");
  }

  private structure(reader: Reader, type: string, depth: number, eofAllowed = false, mapInfo?: MapInfo, id = 0, parent = 0): void {
    const owner: NumberOwner = { type, id, parent, source: this.currentPath, trigger: type === "CommonEvent" ? 5 : 0 };
    const extra = this.maniac && additionalFields[type];
    const fields = structures[type] ?? extra;
    if (!fields) throw new Error(`未支持的结构：${type}`);
    const seen = new Set<number>();
    let animationName: Uint8Array | undefined;
    let largeAnimation = 0;
    while (reader.remaining) {
      this.tick(depth);
      const id = reader.integer();
      if (!id) {
        if (animationName) this.observe?.(animationName, this.currentPath, type, 2, [largeAnimation]);
        return;
      }
      if (seen.has(id)) throw new Error(`重复字段：${type}/${id}`);
      seen.add(id);
      const block = new Reader(reader.take(reader.integer()));
      const kind = fields[id] ?? extra?.[id];
      if (!kind) {
        if (!this.observe) throw new Error(`未支持的字段：${type}/${id}`);
        // Field payloads are length-delimited; skip unknown extension fields.
        this.protect("*", `${this.currentPath}：未支持的字段：${type}/${id}`);
        continue;
      }
      if (kind === "string") {
        const bytes = block.take(block.remaining);
        this.string(bytes);
        this.maniac?.strings.databaseField(type, id, bytes);
        if (this.maniac && type === "Item" && (id === 1 || id === 2)) {
          const nul = bytes.indexOf(0);
          if (nul > 0) this.string(bytes.subarray(0, nul));
        }
        if (type === "Animation" && id === 2) animationName = bytes;
        else this.observe?.(bytes, this.currentPath, type, id);
      }
      else if (kind === "integer") block.integer();
      else if ((type === "CommonEvent" && id === 11) || (type === "EventPage" && id === 33)) owner.trigger = block.integer();
      else if (kind === "commands") this.commands(block, owner);
      else if (kind === "moves") this.moves(block);
      else if (kind.startsWith("array:")) this.array(block, kind.slice(6), depth + 1, type === "Event" || type === "Troop" ? owner.id : parent);
      else if (kind.startsWith("struct:")) this.structure(block, kind.slice(7), depth + 1);
      else if (mapInfo && (id === 2 || id === 4)) {
        const value = block.integer();
        if (id === 2) mapInfo.parent = value;
        else mapInfo.type = value;
      }
      else if (mapInfo && id === 51) {
        const bytes = block.take(block.remaining);
        if (bytes.length !== 16) throw new Error("地图区域矩形长度无效");
        const rect = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const left = rect.getInt32(0, true), top = rect.getInt32(4, true);
        const right = rect.getInt32(8, true), bottom = rect.getInt32(12, true);
        mapInfo.hasAreaRect = left >= 0 && top >= 0 && right > left && bottom > top;
      }
      else {
        const bytes = block.take(block.remaining);
        if (type === "Animation" && id === 3) largeAnimation = bytes.some((byte) => byte !== 0) ? 1 : 0;
      }
      if (block.remaining) throw new Error(`字段长度不一致：${type}/${id}`);
    }
    if (!eofAllowed) throw new Error(`结构缺少结束标记：${type}`);
  }

  private array(reader: Reader, type: string, depth: number, parent = 0): void {
    const count = reader.integer();
    if (count > reader.remaining) throw new Error("数组数量无效");
    const ids = new Set<number>();
    for (let i = 0; i < count; i++) {
      const id = reader.integer();
      if (ids.has(id)) throw new Error("数组 ID 重复");
      ids.add(id);
      const mapInfo = type === "MapInfo" ? { type: -1, parent: 0, hasAreaRect: false } : undefined;
      this.structure(reader, type, depth + 1, false, mapInfo, id, parent);
      if (mapInfo) this.mapInfos.set(id, mapInfo);
    }
  }

  private commands(reader: Reader, owner: NumberOwner): void {
    if (!reader.remaining) return;
    const numbers = this.knownManiac ? this.maniac?.numbers.list(owner) : undefined;
    let offset = 0;
    let script: { mode: number; lines: Uint8Array[] } | undefined;
    while (reader.remaining) {
      this.tick(0);
      const code = reader.integer();
      if (script && code !== 3031) {
        this.maniac!.javascript(script.lines, script.mode, this.currentPath);
        script = undefined;
      }
      if (!code) { // LCF command list sentinel includes indent/string-size/parameter-count.
        if (reader.integer() || reader.integer() || reader.integer() || reader.remaining) throw new Error("事件结束标记无效");
        numbers?.finish();
        return;
      }
      const indent = reader.integer();
      const bytes = reader.take(reader.integer());
      this.string(bytes);
      const nul = this.maniac ? bytes.indexOf(0) : -1;
      if (nul > 0) this.string(bytes.subarray(0, nul));
      // EasyRPG dispatches these scripts only from Comment/Comment_2, with
      // the marker at byte zero and the corresponding patch enabled. DLLs
      // identify DynRPG/Destiny; an unanalysed EasyRPG.ini already preserves
      // all resources and may enable EasyRPG's built-in comment commands.
      if (code === 12410 || code === 22410) {
        // Only actual room or remote record entry points opt in. Local probes,
        // dialogue, ordinary comments and legacy two-seat commands stay offline.
        this.fileHasPartyRoom ||= isPartyRoomRequest(bytes);
        const dynRpg = bytes[0] === 64 && this.commentScriptPatches.has("dynrpg");
        const destiny = bytes[0] === 36 && this.commentScriptPatches.has("destiny");
        const easyRpg = this.commentScriptPatches.has("easyrpg") &&
          new TextDecoder().decode(bytes.subarray(0, 9)) === "@easyrpg_";
        if (dynRpg || destiny || easyRpg) {
          this.protect("*", `${this.currentPath}：注释包含未分析的扩展命令`);
        }
      }
      const count = reader.integer();
      if (count > reader.remaining || count > 100_000) throw new Error("事件参数数量无效");
      if (this.partyBudget) {
        this.partyBudget.charge(count);
        // Preserve nested move-route validation, but do not allocate parameter
        // arrays or run media analysis for ordinary commands.
        if (code !== 11330) {
          for (let i = 0; i < count; i++) reader.integer();
          continue;
        }
      }
      const parameters = Array.from({ length: count }, () => reader.integer());
      // RM2000 1.50 KeyInputProc stores Shift and individual directions in
      // slots 5..9. Legacy players only read the combined flag in slot 2.
      if (code === 11610 && count === 10 && parameters[2] === 0 &&
          parameters.every((value, index) => index === 0 || value <= 1) && parameters.includes(1, 5)) {
        this.fileHasV150Input = true;
      }
      this.observe?.(bytes, this.currentPath, "command", code, parameters);
      const numericUse = numbers?.add(code, indent, parameters, offset++, bytes);
      const extension = code >= 3000 && code < 4000;
      if (this.maniac && extension) this.hasManiacCommands = true;
      if (this.maniac && code === 3030) {
        this.maniac.strings.instruction(code, parameters, this.currentPath, bytes);
        script = { mode: parameters[0] ?? 0, lines: [bytes] };
        continue;
      }
      if (script && code === 3031) { script.lines.push(bytes); continue; }
      if (this.maniac?.command(code, bytes, parameters, this.currentPath, numericUse) && (extension || !this.stockModePossible)) continue;
      if (!commandNames[code]) {
        if (!this.observe) throw new Error(`未支持的事件指令：${code}`);
        // The command envelope has already been read. Preserve all candidates
        // and keep observing subsequent standard commands without guessing.
        this.protect("*", `${this.currentPath}：未支持的事件指令：${code}`);
        continue;
      }
      if (code === 11330) {
        if (parameters.length < 4 || parameters.slice(4).some((value) => value > 255)) throw new Error("移动路线参数无效");
        this.moves(new Reader(Uint8Array.from(parameters.slice(4))));
      }
      if (code === 11110 && mayUseDynamicPictureName(parameters)) {
        this.protect("picture", `${this.currentPath}：图片指令可能动态指定文件名`);
      }
      // The standard form has only literal filenames. Extra parameters can select
      // Maniac string variables. Do not try to evaluate them.
      const limits: Record<number, [number, string]> = {
        10130: [3, "faceset"], 10630: [3, "charset"], 10640: [2, "faceset"],
        10650: [2, "charset"], 10660: [5, "music"], 10670: [4, "sound"],
        10680: [2, "system"], 11510: [4, "music"], 11550: [3, "sound"],
        11720: [6, "panorama"], 10710: [10, "backdrop"], 13210: [0, "backdrop"],
      };
      const limit = limits[code];
      if (limit && count > limit[0]) this.protect(limit[1], `${this.currentPath}：指令 ${code} 含扩展资源参数`);
    }
    throw new Error("事件列表缺少结束标记");
  }

  private moves(reader: Reader): void {
    while (reader.remaining) {
      this.tick(0);
      const code = reader.integer();
      if (code > 41) throw new Error(`未支持的移动指令：${code}`);
      if (code === 32 || code === 33) reader.integer();
      if (code === 34 || code === 35) {
        const bytes = reader.take(reader.integer());
        this.string(bytes);
        this.observe?.(bytes, this.currentPath, "move", code);
        reader.integer();
        if (code === 35) { reader.integer(); reader.integer(); }
      }
    }
  }
}

const onlinePrefix = "@netplay ";
const partyPrefix = onlinePrefix + "party ";
const partyOps = ["open", "create", "join"];
const partyDecoder = new TextDecoder();
const partyFile = /^(?:rpg_rt\.ldb|map\d{4}\.lmu)$/i;

// Only entry points from Kai tools/netplay_v2_commands.tsv. In-session
// actions, capability probes and local recordings do not enable networking.
type EntryPoint = readonly [inputs: number, outputs: number];
const seating = { open: [4, 1], create: [4, 1], join: [4, 1] } as const;
const match = { ...seating, watch: [2, 1], replay: [2, 1] } as const;
const entries: Record<string, Record<string, EntryPoint>> = {
  lock: match, roll: match, table: seating,
  map: { enter: [5, 1] },
  build: { start: [3, 1], temp: [3, 1] },
  world: { enter: [3, 1], visit: [3, 1] },
  notes: { post: [5, 1], read: [3, 3], words: [3, 3], flag: [3, 1], erase: [3, 1] },
  rank: { submit: [3, 3], read: [3, 3], mine: [2, 4] },
  ghost: { find: [3, 3], load: [3, 2], publish: [0, 2] },
};
// Index the small allowlist once. A skipped map never needs text decoding
// or temporary subarrays, even if many comments mention @netplay.
const candidateOps = new Map<number, { domain: string; ops: string[] }[]>();
for (const domain of ["party", ...Object.keys(entries)]) {
  const initial = domain.charCodeAt(0);
  const group = candidateOps.get(initial) ?? [];
  group.push({ domain, ops: domain === "party" ? partyOps : Object.keys(entries[domain]) });
  candidateOps.set(initial, group);
}

function isPartyRoomRequest(bytes: Uint8Array): boolean {
  if (bytes[0] !== 64 || bytes.length > 256) return false;
  const line = partyDecoder.decode(bytes);
  if (!line.startsWith(onlinePrefix)) return false;
  let args: string[], signature: EntryPoint | undefined;
  if (line.startsWith(partyPrefix)) {
    const [op, ...tokens] = line.slice(partyPrefix.length).trim().split(/[ \t]+/);
    if (!partyOps.includes(op) || !tokens.length) return false;
    args = tokens;
  } else {
    // V2 has only ASCII spaces, one output separator and exact arity.
    const [domain, op, ...tokens] = line.replace(/ +$/, "").split(/ +/).slice(1);
    if (!Object.hasOwn(entries, domain) || !Object.hasOwn(entries[domain], op)) return false;
    signature = entries[domain][op];
    args = tokens;
  }
  const ids: number[] = [];
  let writing = false;
  for (const arg of args) {
    if (arg === ">") {
      if (!signature || writing || ids.length !== signature[0]) return false;
      writing = true;
      continue;
    }
    if (!/^\d+(?:\.\.\d+)?$/.test(arg)) return false;
    const [first, last] = arg.split("..").map(Number);
    if (first < 1 || first > 2147483647 || (last !== undefined && (last <= first || last > 2147483647))) return false;
    if (ids.length + 1 + (last ?? first) - first > 6) return false;
    for (let id = first; id <= (last ?? first); id++) {
      if (writing && ids.includes(id)) return false;
      ids.push(id);
    }
  }
  return !signature || (writing && ids.length === signature[0] + signature[1]);
}

// Bound both the cheap probe and the structural pass across the entire upload.
// Worker clocks can be frozen inside a callback, so steps and bytes are hard
// limits. Only time spent in the probe/visitor counts towards elapsed time.
const partyLimits = { bytes: 512 * 1024 ** 2, steps: 8_000_000, milliseconds: 1500 };
class PartyScanBudget {
  private nextCheck = 0;
  private started = 0;
  exhausted = false;

  constructor(private readonly remaining: typeof partyLimits) {}

  begin(length: number) {
    this.started = performance.now();
    this.remaining.bytes -= length;
    this.exhausted ||= this.remaining.bytes < 0 || this.remaining.milliseconds <= 0;
  }

  charge(steps: number) {
    this.remaining.steps -= steps;
    this.nextCheck -= steps;
    if (this.nextCheck <= 0) {
      this.nextCheck = 4096;
      this.exhausted ||= performance.now() - this.started >= this.remaining.milliseconds;
    }
    if (this.exhausted || this.remaining.steps < 0) {
      this.exhausted = true;
      throw new Error("多人联机复核超过分析预算");
    }
  }

  end() {
    this.remaining.milliseconds -= Math.max(0, performance.now() - this.started);
  }
}

// A byte match only selects a candidate. The visitor must still see a real
// Comment/Comment_2 and finish the whole file before the request counts.
function mayRequestPartyRoom(bytes: Uint8Array, budget: PartyScanBudget): boolean {
  for (let i = bytes.indexOf(64); i >= 0; i = bytes.indexOf(64, i + 1)) {
    budget.charge(1);
    let n = 1;
    while (n < onlinePrefix.length && bytes[i + n] === onlinePrefix.charCodeAt(n)) n++;
    if (n < onlinePrefix.length) continue;
    let j = i + n;
    while (j < i + 256 && bytes[j] === 32) j++;
    const group = candidateOps.get(bytes[j]);
    if (!group) continue;
    for (const { domain, ops } of group) {
      let end = 1;
      while (end < domain.length && bytes[j + end] === domain.charCodeAt(end)) end++;
      if (end < domain.length || bytes[j + end] !== 32) continue;
      const legacy = domain === "party";
      let pos = j + end + 1;
      while (pos < i + 256 && (bytes[pos] === 32 || (legacy && bytes[pos] >= 9 && bytes[pos] <= 13))) pos++;
      // The original party parser also accepts non-ASCII leading whitespace.
      if (legacy && bytes[pos] >= 128) return true;
      for (const op of ops) {
        let k = 0;
        while (k < op.length && bytes[pos + k] === op.charCodeAt(k)) k++;
        if (k === op.length && (bytes[pos + k] === 32 || (legacy && bytes[pos + k] === 9))) return true;
      }
    }
  }
  return false;
}

export class PartyRoomScan {
  private readonly budget: PartyScanBudget;
  private visitor?: LcfReferenceScan;
  private found = false;
  private incomplete = false;

  constructor(private readonly verified = new Map<string, boolean>(), limits: Partial<typeof partyLimits> = {}) {
    this.budget = new PartyScanBudget({ ...partyLimits, ...limits });
  }

  get result(): "yes" | "no" | "unknown" {
    return this.found ? "yes" : this.incomplete ? "unknown" : "no";
  }

  needsEntry(path: string) {
    return !this.found && partyFile.test(path);
  }

  // Only pass a digest computed from these bytes, never an unverified claim.
  // No file bytes or upload identities survive in the bounded retry cache.
  consume(path: string, bytes: Uint8Array, sha256: string, observed?: boolean) {
    if (!this.needsEntry(path)) return;
    const key = path.slice(-4).toLowerCase() + sha256;
    let verdict = observed ?? this.verified.get(key);
    if (verdict === undefined && !this.budget.exhausted) {
      this.budget.begin(bytes.length);
      try {
        if (!this.budget.exhausted) {
          if (!mayRequestPartyRoom(bytes, this.budget)) verdict = false;
          else if (bytes.length <= 64 * 1024 ** 2) {
            this.visitor ??= new LcfReferenceScan([], () => false, () => undefined, undefined, this.budget);
            verdict = this.visitor.consume(path, bytes);
          }
        }
      } catch (error) {
        if (!this.budget.exhausted) throw error;
      } finally {
        this.budget.end();
      }
    }
    if (verdict === undefined) {
      this.incomplete = true;
      return;
    }
    this.found ||= verdict;
    this.verified.set(key, verdict);
    if (this.verified.size > 10_000) this.verified.delete(this.verified.keys().next().value!);
  }
}

class Reader {
  private offset = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get remaining(): number { return this.bytes.length - this.offset; }
  integer(): number {
    let value = 0;
    for (let count = 0; count < 5; count++) {
      if (!this.remaining) throw new Error("核心文件截断");
      const byte = this.bytes[this.offset++];
      value = value * 128 + (byte & 127);
      if (value > 0xffffffff) throw new Error("整数越界");
      if (!(byte & 128)) return value;
    }
    throw new Error("整数编码过长");
  }
  take(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.remaining) throw new Error("核心文件长度无效");
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}
