import { DurableObject } from "cloudflare:workers";
import { SEA_ANONYMOUS_NAME, SEA_ROOM_LIMIT, type LegacySeaMessage, type LegacySeaWindow, type SeaAvatarMode, type SeaEvent, type SeaMessage, type SeaModeration, type SeaMuteScope, type SeaSubmission, type SeaWindow } from "@/lib/dto/sea";
import { getUserAvatarSrc } from "@/lib/user-profile";
import type { CharacterPortrait } from "@/lib/character-names";
import type { SeaActor } from "./identity";
import { createSeaFontState, seaFontCodec, seaFontDay, seaFontDeadline, SEA_FONT_GLYPH_COUNT, type SeaFontState } from "./font";

type Row = { id: number; actor_key: string; ip_key: string | null; user_id: number | null; name: string; body: string; avatar_mode: SeaAvatarMode; avatar_blob_sha256: string | null; anonymous_name: string | null; face_index: number; portrait: string | null; created_at: number; hidden_at: number | null };
type Profile = { id: number; display_name: string; avatar_blob_sha256: string | null; status: string };
type Fault = { ok: false; status: number; detail: string; code: string };
type Published = { ok: true; revision: number; repeated: boolean } &
  ({ message: SeaMessage } | { font: LegacySeaWindow["font"]; message: LegacySeaMessage });
const textSocketTag = "text";
const fault = (status: number, detail: string, code: string): Fault => ({ ok: false, status, detail, code });

export class EternalSeaRoom extends DurableObject<CloudflareEnv> {
  private fontsTask?: { day: number; task: Promise<{ current: ReturnType<typeof seaFontCodec>; previous?: ReturnType<typeof seaFontCodec> }> };
  constructor(ctx: DurableObjectState, env: CloudflareEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, actor_key TEXT NOT NULL,
        user_id INTEGER, name TEXT NOT NULL, body TEXT NOT NULL,
        avatar_mode TEXT NOT NULL CHECK(avatar_mode IN ('own','alex')),
        client_message_id TEXT NOT NULL, created_at INTEGER NOT NULL, hidden_at INTEGER,
        UNIQUE(actor_key,client_message_id)
      );
      CREATE INDEX IF NOT EXISTS messages_visible ON messages(id DESC) WHERE hidden_at IS NULL;
      CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO meta VALUES(1,0);
      CREATE TABLE IF NOT EXISTS rates (key TEXT PRIMARY KEY, window INTEGER NOT NULL, count INTEGER NOT NULL, last_sent INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mutes (actor_key TEXT PRIMARY KEY, message_id INTEGER NOT NULL, name TEXT NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS moderation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, operator_id INTEGER NOT NULL, action TEXT NOT NULL, message_id INTEGER NOT NULL, minutes INTEGER, created_at INTEGER NOT NULL);
    `);
    // Existing rooms retain their messages and identity mutes during upgrades.
    for (const [table, columns] of [
      ["messages", [["ip_key", "TEXT"], ["avatar_blob_sha256", "TEXT"], ["anonymous_name", "TEXT"], ["face_index", "INTEGER NOT NULL DEFAULT 0"], ["portrait", "TEXT"]]],
      ["moderation_log", [["scope", "TEXT NOT NULL DEFAULT 'identity'"], ["reason", "TEXT NOT NULL DEFAULT ''"]]],
    ] as const) {
      const existing = new Set(ctx.storage.sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray().map(column => column.name));
      for (const [name, definition] of columns) {
        if (!existing.has(name)) ctx.storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      }
      if (table === "messages" && existing.has("body_format")) {
        ctx.storage.transactionSync(() => {
          ctx.storage.sql.exec("ALTER TABLE messages DROP COLUMN body_format");
          // The same stored messages now render differently in open clients.
          this.advance();
        });
        const sockets = ctx.getWebSockets();
        if (sockets.length) ctx.waitUntil(this.syncSockets(sockets));
      }
    }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      if (await ctx.storage.get<boolean>("avatar-snapshots-backfilled")) return;
      // Old messages have no avatar snapshot. Capture current avatars once,
      // in bounded batches, before serving messages or accepting new posts.
      let after = 0;
      while (true) {
        const rows = ctx.storage.sql.exec<Row>("SELECT * FROM messages WHERE id>? AND avatar_mode='own' ORDER BY id LIMIT ?", after, SEA_ROOM_LIMIT).toArray();
        if (!rows.length) break;
        const users = await this.profiles(rows);
        ctx.storage.transactionSync(() => {
          for (const row of rows) {
            const user = users.get(row.user_id!);
            ctx.storage.sql.exec("UPDATE messages SET avatar_blob_sha256=? WHERE id=?", user?.avatar_blob_sha256 ?? null, row.id);
          }
        });
        after = rows[rows.length - 1].id;
      }
      await ctx.storage.put("avatar-snapshots-backfilled", true);
      this.advance();
    });
  }

  private revision() {
    return this.ctx.storage.sql.exec<{ revision: number }>("SELECT revision FROM meta WHERE id=1").one().revision;
  }
  private fonts() {
    const day = seaFontDay(Date.now());
    if (this.fontsTask?.day !== day) {
      const task = this.ctx.storage.get<{ current: SeaFontState; previous?: SeaFontState }>("fonts").then(async stored => {
        if (stored?.current.day !== day || stored.current.order.length !== SEA_FONT_GLYPH_COUNT) {
          stored = { current: createSeaFontState(day),
            previous: stored && (stored.current.day === day || stored.current.day === day - 1) ? stored.current : undefined };
          await this.ctx.storage.put("fonts", stored);
          this.advance();
        }
        await this.ctx.storage.setAlarm(seaFontDeadline(day));
        return { current: seaFontCodec(stored.current), previous: stored.previous ? seaFontCodec(stored.previous) : undefined };
      }).catch(error => { this.fontsTask = undefined; throw error; });
      this.fontsTask = { day, task };
    }
    return this.fontsTask.task;
  }
  async font(id: string) {
    const { current, previous } = await this.fonts();
    const codec = [current, previous].find(item => item?.font.id === id);
    return codec?.bytes() ?? null;
  }
  async alarm() {
    await this.syncSockets(this.ctx.getWebSockets());
  }
  private advance() {
    return this.ctx.storage.sql.exec<{ revision: number }>("UPDATE meta SET revision=revision+1 WHERE id=1 RETURNING revision").one().revision;
  }
  private row(id: number) {
    return this.ctx.storage.sql.exec<Row>("SELECT * FROM messages WHERE id=?", id).toArray()[0];
  }
  private async profiles(rows: Row[]) {
    const ids = [...new Set(rows.filter(r => r.user_id !== null).map(r => r.user_id!))];
    const profiles = ids.length
      ? (await this.env.DB.prepare(`SELECT id,display_name,avatar_blob_sha256,status FROM users WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<Profile>()).results
      : [];
    return new Map(profiles.map(user => [user.id, user]));
  }
  private decorate(rows: Row[]): SeaMessage[] {
    return rows.map(row => {
      return {
        id: row.id, name: row.avatar_mode === "alex" ? row.anonymous_name ?? SEA_ANONYMOUS_NAME : row.name,
        body: row.body, faceIndex: row.face_index,
        anonymous: row.avatar_mode === "alex" || undefined,
        ...(row.avatar_mode === "own" && row.user_id !== null ? { publicAuthorId: row.user_id } : {}),
        portrait: row.portrait ? JSON.parse(row.portrait) as CharacterPortrait : undefined,
        avatarUrl: row.avatar_mode === "own" && row.avatar_blob_sha256 ? getUserAvatarSrc(row.avatar_blob_sha256) : undefined,
        side: row.id % 2 ? "left" : "right", createdAt: new Date(row.created_at).toISOString(),
      };
    });
  }
  private textWindow?: SeaWindow;
  private legacyWindow?: LegacySeaWindow;
  textSnapshot(): SeaWindow {
    const revision = this.revision();
    if (this.textWindow?.revision === revision) return this.textWindow;
    const rows = this.ctx.storage.sql.exec<Row>("SELECT * FROM messages WHERE hidden_at IS NULL ORDER BY id DESC LIMIT ?", SEA_ROOM_LIMIT).toArray().reverse();
    return this.textWindow = { revision, messages: this.decorate(rows) };
  }
  async snapshot(): Promise<LegacySeaWindow> {
    const { current } = await this.fonts();
    const { revision, messages } = this.textSnapshot();
    if (this.legacyWindow?.revision === revision && this.legacyWindow.font.id === current.font.id) return this.legacyWindow;
    return this.legacyWindow = { revision, font: current.font, messages: messages.map(current.message) };
  }
  private async syncSockets(sockets: WebSocket[]) {
    const text = JSON.stringify({ type: "sync", revision: this.revision(), canSync: true } satisfies SeaEvent);
    const legacy: WebSocket[] = [];
    for (const socket of sockets) {
      if (this.ctx.getTags(socket).includes(textSocketTag)) {
        try { socket.send(text); } catch { this.close(socket, 1011, "连接已失效"); }
      } else {
        legacy.push(socket);
      }
    }
    if (!legacy.length) return;
    const { current } = await this.fonts();
    const sync = JSON.stringify({ type: "sync", revision: this.revision(), fontId: current.font.id });
    let snapshot: string | undefined;
    for (const socket of legacy) {
      const versioned = this.ctx.getTags(socket).includes("sync-v1");
      if (!versioned && snapshot === undefined) {
        const { revision, messages } = await this.snapshot();
        snapshot = JSON.stringify({ type: "snapshot", revision, messages });
      }
      try { socket.send(versioned ? sync : snapshot!); } catch { this.close(socket, 1011, "连接已失效"); }
    }
  }
  async moderation(requestedPage = 1): Promise<SeaModeration> {
    const revision = this.revision();
    const total = this.ctx.storage.sql.exec<{ total: number }>("SELECT COUNT(*) AS total FROM messages").one().total;
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / SEA_ROOM_LIMIT)));
    const rows = this.ctx.storage.sql.exec<Row>("SELECT * FROM messages ORDER BY id DESC LIMIT ? OFFSET ?", SEA_ROOM_LIMIT, (page - 1) * SEA_ROOM_LIMIT).toArray();
    const users = await this.profiles(rows);
    return {
      window: { revision, messages: this.decorate(rows).map((message, index) => {
        const row = rows[index];
        const user = row.user_id === null ? undefined : users.get(row.user_id);
        return {
          ...message,
          avatarUrl: user && user.status !== "deleted" ? getUserAvatarSrc(user.avatar_blob_sha256) : undefined,
          authorName: user?.status === "deleted" ? "账户已注销" : user?.display_name ?? row.name,
          authorAvatarBlobSha256: user && user.status !== "deleted" ? user.avatar_blob_sha256 : null,
          guest: row.user_id === null,
          anonymous: row.avatar_mode === "alex",
          hiddenAt: row.hidden_at,
          canMuteIp: row.ip_key !== null,
        };
      }) },
      page, total,
      mutes: this.ctx.storage.sql.exec<{ actor_key: string; message_id: number; name: string; until: number; reason: string }>(`SELECT m.actor_key,m.message_id,m.name,m.until,
        COALESCE((SELECT reason FROM moderation_log l WHERE l.message_id=m.message_id AND l.action='mute'
          AND l.scope=CASE WHEN m.actor_key LIKE 'ip:%' THEN 'ip' ELSE 'identity' END ORDER BY l.id DESC LIMIT 1),'') AS reason
        FROM mutes m WHERE m.until=0 OR m.until>? ORDER BY m.until=0 DESC,m.until DESC`, Date.now()).toArray()
        .map(row => ({ messageId: row.message_id, name: row.name, until: row.until, scope: row.actor_key.startsWith("ip:") ? "ip" : "identity", reason: row.reason })),
    };
  }
  async publish(actor: SeaActor, input: SeaSubmission & { portrait?: CharacterPortrait }, text = false): Promise<Published | Fault> {
    const current = !text || this.ctx.getWebSockets().length !== this.ctx.getWebSockets(textSocketTag).length
      ? (await this.fonts()).current : undefined;
    const now = Date.now();
    const portrait = input.portrait ? JSON.stringify(input.portrait) : null;
    const result = this.ctx.storage.transactionSync(() => {
      const old = this.ctx.storage.sql.exec<Row>("SELECT * FROM messages WHERE actor_key=? AND client_message_id=?", actor.key, input.clientMessageId).toArray()[0];
      if (old) {
        if (old.body !== input.body || old.avatar_mode !== input.avatarMode
          || old.anonymous_name !== (input.anonymousName ?? null) || old.face_index !== (input.faceIndex ?? 0)
          || old.portrait !== portrait)
          return fault(409, "同一次提交的内容发生变化", "sea_request_conflict");
        return { row: old, revision: this.revision(), repeated: true };
      }
      if (this.ctx.storage.sql.exec("SELECT 1 FROM mutes WHERE actor_key IN (?,?) AND (until=0 OR until>?)", actor.key, `ip:${actor.ipKey}`, now).toArray().length)
        return fault(403, "当前身份暂时无法发言", "sea_muted");
      const window = Math.floor(now / 60000);
      for (const [key, maximum, interval] of [[actor.key, 20, 3000], [`ip:${actor.ipKey}`, 60, 0]] as const) {
        const rate = this.ctx.storage.sql.exec<{ window: number; count: number; last_sent: number }>("SELECT * FROM rates WHERE key=?", key).toArray()[0];
        if (rate && ((rate.window === window && rate.count >= maximum) || now - rate.last_sent < interval))
          return fault(429, "发言过于频繁，请稍后再试", "sea_rate_limited");
      }
      this.ctx.storage.sql.exec("DELETE FROM rates WHERE window<?", window - 2);
      this.ctx.storage.sql.exec("DELETE FROM mutes WHERE until<>0 AND until<=?", now);
      for (const key of [actor.key, `ip:${actor.ipKey}`]) {
        this.ctx.storage.sql.exec(`INSERT INTO rates VALUES(?,?,1,?)
          ON CONFLICT(key) DO UPDATE SET count=CASE WHEN window=excluded.window THEN count+1 ELSE 1 END,window=excluded.window,last_sent=excluded.last_sent`, key, window, now);
      }
      const id = this.ctx.storage.sql.exec<{ id: number }>(`INSERT INTO messages(
        actor_key,ip_key,user_id,name,body,avatar_mode,avatar_blob_sha256,anonymous_name,face_index,portrait,client_message_id,created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, actor.key, actor.ipKey, actor.userId, actor.name, input.body, input.avatarMode,
        input.avatarMode === "own" ? actor.avatarBlobSha256 : null, input.anonymousName ?? null, input.faceIndex ?? 0, portrait, input.clientMessageId, now).one().id;
      return { row: this.row(id)!, revision: this.advance(), repeated: false };
    });
    if ("ok" in result) return result;
    const message = this.decorate([result.row])[0];
    const legacy = current?.message(message);
    const { revision, repeated } = result;
    if (!repeated) this.broadcast({ type: "message", revision, message }, legacy);
    return !text && current && legacy
      ? { ok: true, revision, repeated, font: current.font, message: legacy }
      : { ok: true, revision, repeated, message };
  }
  async hide(id: number, operatorId: number) {
    const found = this.ctx.storage.transactionSync(() => {
      if (!this.row(id)) return false;
      const changed = this.ctx.storage.sql.exec("UPDATE messages SET hidden_at=? WHERE id=? AND hidden_at IS NULL RETURNING id", Date.now(), id).toArray().length;
      if (changed) {
        this.advance();
        this.ctx.storage.sql.exec("INSERT INTO moderation_log(operator_id,action,message_id,created_at) VALUES(?,'hide',?,?)", operatorId, id, Date.now());
      }
      return true;
    });
    if (found) await this.syncSockets(this.ctx.getWebSockets());
    return found;
  }
  mute(id: number, minutes: number | null, operatorId: number, scope: SeaMuteScope = "identity", reason = "") {
    return this.ctx.storage.transactionSync(() => {
      const row = this.row(id);
      if (!row) return false;
      if (scope === "ip" && !row.ip_key) return false;
      const key = scope === "ip" ? `ip:${row.ip_key}` : row.actor_key;
      if (minutes === 0) this.ctx.storage.sql.exec("DELETE FROM mutes WHERE actor_key=?", key);
      else this.ctx.storage.sql.exec("INSERT INTO mutes(actor_key,message_id,name,until) VALUES(?,?,?,?) ON CONFLICT(actor_key) DO UPDATE SET message_id=excluded.message_id,name=excluded.name,until=excluded.until",
        key, id, row.name, minutes === null ? 0 : Date.now() + minutes * 60000);
      this.ctx.storage.sql.exec("INSERT INTO moderation_log(operator_id,action,message_id,minutes,created_at,scope,reason) VALUES(?,'mute',?,?,?,?,?)", operatorId, id, minutes, Date.now(), scope, reason);
      return true;
    });
  }
  private broadcast(event: Extract<SeaEvent, { type: "message" }>, legacyMessage?: LegacySeaMessage) {
    const text = JSON.stringify(event);
    const legacy = legacyMessage && JSON.stringify({ ...event, message: legacyMessage });
    for (const socket of this.ctx.getWebSockets()) {
      const payload = this.ctx.getTags(socket).includes(textSocketTag) ? text : legacy;
      if (!payload) continue;
      try { socket.send(payload); } catch { this.close(socket, 1011, "连接已失效"); }
    }
  }
  private close(socket: WebSocket, code: number, reason: string) {
    try { socket.close(code, reason); }
    catch { /* A disconnected peer must not interrupt broadcasts or storage results. */ }
  }
  async fetch(request: Request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("需要 WebSocket", { status: 426 });
    const ip = request.headers.get("X-Sea-IP");
    if (!ip || !/^[A-Za-z0-9_-]{43}$/.test(ip)) return new Response("访问来源无效", { status: 403 });
    if (this.ctx.getWebSockets(ip).length >= 20 || this.ctx.getWebSockets().length >= 1000)
      return new Response("连接过多", { status: 429 });
    const pair = new WebSocketPair();
    const params = new URL(request.url).searchParams;
    const tags = [ip];
    if (params.get("format") === "text") tags.push(textSocketTag);
    else if (params.get("sync") === "1") tags.push("sync-v1");
    this.ctx.acceptWebSocket(pair[1], tags);
    this.ctx.waitUntil(this.syncSockets([pair[1]]).catch(() => this.close(pair[1], 1011, "同步失败")));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    // Regular ping/pong stays on the hibernation auto-response path.
    if (message === "sync" && this.ctx.getTags(socket).includes(textSocketTag))
      return this.syncSockets([socket]);
    this.close(socket, 1008, "请通过发言接口提交");
  }
  webSocketClose(socket: WebSocket) { this.close(socket, 1000, "连接已结束"); }
  webSocketError(socket: WebSocket) { this.close(socket, 1011, "连接已失效"); }
}
