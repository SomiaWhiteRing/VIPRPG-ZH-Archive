// One pool per authenticated service space. There is no shared state with
// duel rooms: seat numbers only address a single, frozen match roster.
import { randomBytes, randomUUID } from "node:crypto";

import { PartyRoutes } from "./netplay-party-routes.mjs";
import { createWorld } from "./netplay-party-world.mjs";
import { Turns } from "./netplay-party-turns.mjs";

const missing = 1, full = 2, incompatible = 3, denied = 4, invalid = 5;
const unready = 6, stale = 7, conflict = 8, timeout = 9, exhausted = 10;
const integer = (n, low = -2147483648, high = 2147483647) => Number.isInteger(n) && n >= low && n <= high;
const random = () => 1 + randomBytes(4).readUInt32LE(0) % 999999;
const chunkSize = 512;
const encoder = new TextEncoder();

function loadShared(store, room, rules) {
  const entries = store.load(room, rules);
  if (!(entries instanceof Map) || entries.size > 256) throw new Error("Invalid shared storage");
  for (const [key, value] of entries) {
    if (!integer(key, 0, 999999) || !integer(value)) throw new Error("Invalid shared variable");
  }
  return new Map(entries);
}

function close(socket) {
  try { socket.close(1000); } catch { /* the transport already closed */ }
}

function send(member, data) {
  const socket = member.socket;
  if (socket?.readyState !== 1) return;
  if (socket.bufferedAmount > 512 * 1024) return close(socket);
  try { socket.send(JSON.stringify(data)); } catch { close(socket); }
}

function emit(peer, name, values) {
  if (peer.ext) send(peer, {op: "update", name, values, epoch: peer.epoch});
}

function error(member, code, fatal = false) {
  send(member, {op: "error", error: code, fatal: Number(fatal)});
  if (fatal) close(member.socket);
}

// Only received input bytes are recorded. Observers can read the complete
// prefix, never the speculative tail. All consumers share these same chunks.
class Match {
  constructor(count, previous, now) {
    this.id = previous ? previous % 999999 + 1 : random();
    this.seed = random();
    this.count = count;
    this.next = Array(count).fill(0);
    this.chunks = [];
    this.through = 0;
    this.progress = now;
    this.map = 0;
    this.phase = 3;
  }

  row(frame) {
    const offset = frame % chunkSize * this.count;
    return this.chunks[Math.floor(frame / chunkSize)].subarray(offset, offset + this.count);
  }

  page(start, end) {
    const frames = [];
    for (let f = start; f < end; f++) frames.push([...this.row(f)]);
    return {op: "frames", match: this.id, start, frames};
  }
}

class PartyRoom {
  constructor(pool, id, {mode, min, max, rules}) {
    this.pool = pool;
    this.id = id;
    this.mode = mode;
    this.min = min;
    this.max = max;
    this.rules = rules;
    this.players = [];
    this.viewers = new Set();
    this.records = new Set();
    if (mode === 2) this.turns = new Turns(this, emit);
    this.store = mode === 2 ? pool.store : undefined;
    this.shared = this.store ? loadShared(this.store, id, rules) : new Map();
  }

  collect() {
    // A slow viewer may still be paging through an earlier round.
    const keep = new Set([...this.viewers].map(p => p.record));
    if (this.players.length) {
      keep.add(this.current);
      keep.add(this.last);
    } else {
      // A completed viewer must not reserve the room number or tear down
      // another match that subsequently reuses it.
      if (this.pool.rooms.get(this.id) === this) this.pool.rooms.delete(this.id);
      this.current = this.last = null;
    }
    for (const record of this.records) {
      if (keep.has(record)) continue;
      this.pool.bytes -= record.chunks.length * chunkSize * record.count;
      this.records.delete(record);
    }
  }

  state(p) {
    const m = p.role ? p.record : this.current;
    let phase = m?.phase ?? 2;
    if (p.role && phase >= 3) phase = !p.loaded ? 3 :
      phase === 5 && p.cursor === m.through ? 5 : Math.min(4, phase);
    send(p, {op: "room", phase,
      ...(p.ext && {world: 1, team: p.team, archive: Number(!!this.pool.archive && !!p.account),
        persistent: Number(!!this.pool.store)}), host: Number(p === this.players[0]), self: p.seat,
      count: m?.count ?? this.players.length, mode: this.mode, rules: this.rules,
      match: m?.id ?? 0, seed: m?.seed ?? 0, map: m?.map ?? 0, error: m?.error ?? 0,
      ready: this.players.map(player => player.ready), result: phase === 5 ? m.result : 0,
      ...(m?.phase === 5 && {endFrame: m.through - 1}),
      ...(phase === 4 && !p.role && {token: p.token})});
  }

  publish() {
    for (const p of this.players) this.state(p);
    for (const p of this.viewers) if (!p.record || p.record === this.current) this.state(p);
  }

  roster() {
    this.turns?.cancel();
    // Lobby seats are contiguous. Any change invalidates readiness and poses.
    this.players.forEach((p, i) => {
      p.seat = i + 1;
      p.ready = 0;
      p.pose = null;
      send(p, {op: "clear", roster: true});
    });
    this.publish();
    if (this.mode === 2) for (const p of this.players) this.syncWorld(p);
  }

  syncWorld(p) {
    if (!p.ext) return;
    try { this.pool.world.sync(this, p, emit); }
    catch { error(p, exhausted, true); }
  }

  join(p, request) {
    if (this.rules !== request.rules || this.mode !== request.mode ||
        (!request.role && (this.min !== request.min || this.max !== request.max))) return error(p, incompatible, true);
    if (request.role) {
      if (this.viewers.size >= this.pool.limit) return error(p, full, true);
      const record = request.role === 2 ? this.last : this.current;
      if (this.mode === 2 || (request.role === 2 && !record) || record?.phase === -1) return error(p, missing, true);
      Object.assign(p, {room: this, role: request.role, seat: 0, record, cursor: 0});
      this.viewers.add(p);
      this.state(p);
      return;
    }
    if (this.current || this.players.length >= Math.min(this.max || this.pool.limit, this.pool.limit))
      return error(p, full, true);
    Object.assign(p, {room: this, role: 0, zone: 0, epoch: 0, serial: 0,
      ext: this.mode === 2 && request.ext === 1, hybrid: this.mode === 1 && request.hybrid === 1});
    this.players.push(p);
    this.roster();
    for (const [key, value] of this.shared) send(p, {op: "shared", key, value});
  }

  abort(code) {
    const m = this.current;
    m.phase = -1;
    m.routes = undefined;
    m.error = code;
    for (const p of [...this.players]) error(p, code, true);
    for (const p of this.viewers) if (p.record === m) error(p, code, true);
  }

  remove(p) {
    if (p.role) this.viewers.delete(p);
    else {
      if (this.current?.phase === 4) this.abort(timeout);
      this.players.splice(this.players.indexOf(p), 1);
      if (this.mode === 2) {
        this.pool.archive?.leave(this, p);
        this.pool.world.leave(this, p, emit);
      }
      if (!this.current || this.current.phase === 3) {
        if (this.current) {
          for (const v of this.viewers) if (v.record === this.current)
            Object.assign(v, {record: null, loaded: 0, cursor: 0, live: false});
          this.current = null;
        }
        if (this.players.length) this.roster();
      } else if (this.current.phase === 5) this.publish();
      if (!this.players.length) {
        for (const v of this.viewers) if (!v.record) error(v, missing, true);
      }
    }
    this.collect();
  }

  launch(now) {
    if (this.mode === 2 || this.players.length < this.min || !this.players.every(p => p.ready)) return false;
    const m = this.current = new Match(this.players.length, this.previous, now);
    this.previous = m.id;
    this.records.add(m);
    for (const p of this.players) Object.assign(p, {loaded: false, report: null, token: randomUUID(), retry: null});
    for (const v of this.viewers) if (!v.record) v.record = m;
    this.publish();
    if (this.mode === 1 && this.players.some(p => p.hybrid)) m.routes = new PartyRoutes(m.id, this.players, send);
    return true;
  }

  loaded(p, data, now) {
    const m = p.role ? p.record : this.current;
    if (!m || data.match !== m.id || m.phase < 3 || p.loaded) return;
    if (!integer(data.map, 1, 9999)) return error(p, invalid);
    if (!p.role && !m.map) m.map = data.map;
    if (m.map && data.map !== m.map) return p.role ? error(p, conflict, true) : this.abort(conflict);
    p.loaded = data.map;
    if (p.role) return this.state(p);
    if (!this.players.every(player => player.loaded)) return;
    m.phase = 4;
    m.progress = now;
    for (const v of this.viewers) {
      if (v.record === m && v.loaded && v.loaded !== m.map) error(v, conflict, true);
    }
    this.publish();
  }

  deliver(v) {
    const m = v.record;
    const end = Math.min(v.cursor + 128, m.through);
    v.live = end === m.through;
    send(v, {...m.page(v.cursor, end), live: Number(v.live)});
    v.cursor = end;
    if (v.live && m.phase === 5) this.state(v);
  }

  input(p, {frame, keys}, now) {
    const m = this.current;
    const i = p.seat - 1;
    if (!integer(frame, 0) || !integer(keys, 0, 255)) return error(p, invalid);
    if (frame < m.next[i]) {
      if (m.row(frame)[i] !== keys) this.abort(conflict);
      return;
    }
    if (p.report || frame !== m.next[i] || frame >= m.through + 64) return error(p, stale);
    if (frame >= 216000) return this.abort(exhausted);
    if (frame === m.chunks.length * chunkSize) {
      const bytes = chunkSize * m.count;
      if (this.pool.bytes + bytes > this.pool.maxBytes) return this.abort(exhausted);
      this.pool.bytes += bytes;
      m.chunks.push(new Uint8Array(bytes));
    }
    m.row(frame)[i] = keys;
    m.next[i]++;
    for (const player of this.players) send(player, {op: "input", match: m.id, seat: p.seat, frame, keys});
    const end = Math.min(...m.next);
    if (end <= m.through) return;
    m.through = end;
    m.progress = now;
    for (const v of this.viewers) if (v.record === m && v.live) this.deliver(v);
  }

  finish(p, {frame, value}, now) {
    const m = this.current;
    if (!integer(frame, 0, m.through - 1) || !integer(value)) return error(p, invalid);
    if (m.report && (m.report.frame !== frame || m.report.value !== value)) return this.abort(conflict);
    m.report ??= {frame, value, at: now};
    p.report = true;
    this.settle(m);
  }

  settle(m) {
    // A disconnected reporter needs the same terminal decision. Keep the
    // match resumable until they return, or abort it on expiry for everyone.
    if (!this.players.every(player => player.report && player.socket?.readyState === 1)) return;
    m.phase = 5;
    m.routes = undefined;
    m.result = m.report.value;
    m.through = m.report.frame + 1;
    // Speculative input sent beyond the agreed end is not part of the replay.
    for (const v of this.viewers) if (v.record === m) v.cursor = Math.min(v.cursor, m.through);
    this.last = m;
    this.collect();
    this.publish();
  }

  resume(c, data, now) {
    const m = this.current;
    // A second drop can lose the response containing the rotated token.
    // Retry only on a disconnected seat, before acknowledgement or expiry.
    const p = this.players.find(player => player.account === c.account && (player.token === data.token ||
      (!player.connection && player.retry && player.retry.token === data.token && now < player.retry.until)));
    if (m?.phase !== 4 || data.match !== m.id || !p || now >= p.expires ||
        !integer(data.frame, Math.max(0, m.through - 256), m.through)) return error(c, stale, true);
    const previous = p.connection;
    if (previous) {
      previous.member = null;
      close(previous.socket);
    }
    p.socket = c.socket;
    p.connection = c;
    c.member = p;
    if (p.token === data.token) p.retry = {token: p.token, until: p.expires ?? now + 10000};
    p.expires = undefined;
    p.token = randomUUID();
    this.state(p);
    for (let f = data.frame; f < m.through; f += 128) send(p, m.page(f, Math.min(f + 128, m.through)));
    m.next.forEach((next, i) => {
      for (let f = m.through; f < next; f++)
        send(p, {op: "input", match: m.id, seat: i + 1, frame: f, keys: m.row(f)[i]});
    });
    send(p, {op: "resumed", next: m.next[p.seat - 1]});
    this.settle(m);
  }

  social(p, data) {
    const {op, to, key, value, x, y, dir} = data;
    if (op === "send" && integer(to, 0, this.players.length) && integer(value)) {
      for (const peer of this.players) if (!to || peer.seat === to) send(peer, {op: "message", from: p.seat, value});
    } else if (op === "zone" && integer(value, 0)) {
      if (p.ext && !integer(data.epoch, 1)) return error(p, invalid);
      if (p.ext) p.epoch = data.epoch;
      send(p, {op: "clear", epoch: p.epoch});
      for (const peer of this.players) if (peer !== p) {
        if (peer.zone === p.zone) send(peer, {op: "gone", seat: p.seat});
        if (peer.zone === value && peer.pose) send(p, peer.pose);
      }
      p.zone = value;
      p.pose = null;
      this.syncWorld(p);
    } else if (op === "pose" && integer(x) && integer(y) && integer(dir, 0, 9)) {
      p.pose = {op, seat: p.seat, x, y, dir};
      for (const peer of this.players) if (peer !== p && peer.zone === p.zone) send(peer, p.pose);
    } else if (op === "cas" && integer(key, 0, 999999) && integer(value) && integer(data.expected)) {
      let before = this.shared.get(key) ?? 0;
      let ok = before === data.expected && (!value || this.shared.has(key) || this.shared.size < 256);
      // Optional single-writer storage belongs to social spaces only. Never
      // announce a successful mutation until its transaction has committed.
      if (ok && this.store) {
        try {
          ok = this.store.commit(this.id, this.rules, key, before, value) === true;
          if (!ok) {
            this.shared = loadShared(this.store, this.id, this.rules);
            before = this.shared.get(key) ?? 0;
            for (const peer of this.players) send(peer, {op: "shared", key, value: before});
          }
        } catch {
          ok = false;
          error(p, exhausted);
        }
      }
      if (ok) {
        if (value) this.shared.set(key, value);
        else this.shared.delete(key);
        for (const peer of this.players) send(peer, {op: "shared", key, value});
      }
      send(p, {op, key, status: ok ? 1 : -1, value: ok ? value : before});
    } else error(p, invalid);
  }

  command(p, data, now) {
    const {serial, name, args} = data;
    const reply = (status, values = []) => send(p, {op: "reply", serial, status, values});
    if (!p.ext || !integer(serial, 1) || serial !== p.serial + 1) return reply(-stale);
    p.serial = serial;
    if (typeof name !== "string" || !Array.isArray(args) || args.length > 6 ||
        !args.every(arg => integer(arg))) return reply(-invalid);
    try {
      let values = this.turns.command(p, name, args, now);
      if (values === null) values = this.pool.archive?.command(this, p, name, args, emit) ?? null;
      if (values === null) values = this.pool.world.command(this, p, name, args, emit);
      if (values === null) return reply(-incompatible);
      if (!Array.isArray(values)) return reply(-denied);
      reply(1, values);
    } catch (cause) {
      reply(cause instanceof RangeError ? -invalid : -denied);
    }
  }

  receive(p, data, now) {
    const m = this.current;
    if (data.op === "route") {
      if (!p.role && (m?.phase === 3 || m?.phase === 4)) m.routes?.receive(p, data, now);
      return;
    }
    if (data.op === "command" && this.mode === 2 && !p.role) return this.command(p, data, now);
    if (data.op === "loaded") return this.loaded(p, data, now);
    if (p.role) {
      const r = p.record;
      if (data.op !== "pull" || !p.loaded || !r || data.match !== r.id || r.phase < 4 ||
          data.frame !== p.cursor || p.live) return error(p, denied);
      return this.deliver(p);
    }
    if (!m) {
      if (data.op === "ready" && integer(data.value, 0, 1)) {
        p.ready = data.value;
        this.publish();
      } else if (data.op === "launch") {
        if (p !== this.players[0]) return error(p, denied);
        if (!this.launch(now)) error(p, unready);
      } else this.social(p, data);
      return;
    }
    if (data.op === "reset" && p === this.players[0] && m.phase === 5) {
      this.current = null;
      this.roster();
      this.collect();
      return;
    }
    if (data.match !== m.id || m.phase !== 4) return;
    if (data.op === "input") this.input(p, data, now);
    else if (data.op === "finish") this.finish(p, data, now);
    else error(p, denied);
  }
}

// The caller already checked the URL, space access, origin and (where
// available) signed identity. The JSON handshake cannot change any of them.
export class PartyPool {
  constructor({limit = 32, maxBytes = 32 * 1024 * 1024, clock = Date.now, store, world, archive} = {}) {
    this.limit = limit;
    this.maxBytes = maxBytes;
    this.clock = clock;
    this.store = store;
    this.world = world ?? createWorld({clock});
    this.archive = archive;
    this.rooms = new Map();
    this.connections = new Set();
    this.bytes = 0;
  }

  connect(id, socket, account = "", team = 0) {
    if (this.connections.size >= 512 || !integer(id, 1, 999999)) return close(socket);
    const c = {id, socket, account, team, seen: this.clock(), budget: 240};
    this.connections.add(c);
    if (!this.timer) {
      this.timer = setInterval(() => this.sweep(), 1000);
      this.timer.unref?.();
    }
    socket.addEventListener("message", ({data}) => {
      if (this.connections.has(c)) this.receive(c, data);
    });
    socket.addEventListener("close", () => this.disconnect(c));
    socket.addEventListener("error", () => this.disconnect(c));
  }

  disconnect(c, leave = false) {
    if (!this.connections.delete(c)) return;
    const p = c.member;
    if (p?.room && p.connection === c) {
      p.connection = p.socket = null;
      if (!leave && !p.role && p.room.current?.phase === 4) p.expires = this.clock() + 10000;
      else p.room.remove(p);
    }
    close(c.socket);
    if (!this.connections.size && !this.rooms.size) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  sweep() {
    const now = this.clock();
    for (const c of this.connections) {
      if (now - c.seen >= (c.member ? 15000 : 5000)) this.disconnect(c);
    }
    if (!this.store) this.world.tick();
    for (const room of this.rooms.values()) {
      room.turns?.tick(now);
      const m = room.current;
      if (m && ((m.phase === 3 && now - m.progress >= 30000) ||
          (m.phase === 4 && now - (m.report?.at ?? m.progress) >= 30000))) room.abort(timeout);
      for (const p of [...room.players]) {
        if (m?.phase === -1 && p.connection) this.disconnect(p.connection, true);
        else if (p.expires && (now >= p.expires || m?.phase !== 4)) room.remove(p);
      }
    }
    if (!this.connections.size && !this.rooms.size) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  receive(c, text) {
    const now = this.clock();
    c.budget = Math.min(240, c.budget + Math.max(0, now - c.seen) * 0.12) - 1;
    if (c.budget < 0 || typeof text !== "string" || text.length > 2048 || encoder.encode(text).length > 2048)
      return this.disconnect(c, true);
    let data;
    try { data = JSON.parse(text); } catch { return this.disconnect(c, true); }
    if (!data || typeof data.op !== "string") return this.disconnect(c, true);
    if (data.op === "leave") return this.disconnect(c, true);
    if (c.member) {
      c.seen = now;
      // The Kai worker waits for the resume response before sending again.
      c.member.retry = null;
      if (data.op === "ping") return send(c, {op: "pong"});
      return c.member.room.receive(c.member, data, now);
    }
    const room = this.rooms.get(c.id);
    if (data.op === "resume") {
      if (!room) return error(c, missing, true);
      return room.resume(c, data, now);
    }
    const {kind, mode, min, max, role, rules} = data;
    if (data.op !== "join" || !integer(kind, 0, 2) || !integer(mode, 0, 2) ||
        !integer(role, 0, 2) || !integer(min, 1) || !integer(max, 0) ||
        (max && min > max) || !integer(rules, 0)) return error(c, invalid, true);
    if (min > this.limit) return error(c, exhausted, true);
    if (!room && (kind === 2 || role)) return error(c, missing, true);
    if (room && (kind === 1 || !room.players.length)) return error(c, full, true);
    if (!room && this.rooms.size >= 128) return error(c, exhausted, true);
    let target = room;
    if (!target) {
      try { target = new PartyRoom(this, c.id, data); }
      catch { return error(c, exhausted, true); }
      this.rooms.set(c.id, target);
    }
    const member = {connection: c, socket: c.socket, account: c.account, team: c.team};
    target.join(member, data);
    if (member.room) c.member = member;
  }
}
