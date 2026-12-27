// One pool per authenticated service space. There is no shared state with
// duel rooms: seat numbers only address a single, frozen match roster.
import { randomBytes, randomUUID } from "node:crypto";

import { Domains } from "./netplay-party-domains.mjs";
import { PartyBudget } from "./netplay-party-budget.mjs";
import { PartyRoutes } from "./netplay-party-routes.mjs";
import { createWorld } from "./netplay-party-world.mjs";
import { Turns } from "./netplay-party-turns.mjs";

const missing = 1, full = 2, incompatible = 3, denied = 4, invalid = 5;
const unready = 6, stale = 7, conflict = 8, timeout = 9, exhausted = 10;
const integer = (n, low = -2147483648, high = 2147483647) => Number.isInteger(n) && n >= low && n <= high;
const random = () => 1 + randomBytes(4).readUInt32LE(0) % 999999;
const chunkSize = 512;
const batchSize = 16, batchDelay = 2;
const queueLimit = 512 * 1024;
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
  sendEncoded(member, JSON.stringify(data));
}

function sendEncoded(member, text, settlement = false) {
  const socket = member.socket;
  if (socket?.readyState !== 1) return;
  const peer = member.member ?? member;
  const room = peer.room;
  const queued = socket.bufferedAmount ?? 0;
  if (room && queued > room.pool.budget.metrics.queuePeak) room.pool.budget.metrics.queuePeak = queued;
  if (queued > queueLimit) return close(socket);
  let marker;
  if (room) {
    // Only typed protocol values leave the server. Count UTF-8 exactly for
    // opaque route strings while keeping numeric packet fan-out allocation-free.
    const size = /[\u0080-\uffff]/.test(text) ? encoder.encode(text).length : text.length;
    // Some transports have no reliable bufferedAmount. A negotiated
    // marker acknowledges bytes delivered before it, not subsequent sends.
    const c = peer.connection;
    if (peer.flow && c) {
      c.queued = (c.queued ?? 0) + size;
      if (c.queued > queueLimit) return close(socket);
      if (!settlement && !c.waiting && c.queued >= 65536) {
        c.waiting = c.queued;
        c.marker = nextVersion(c.marker ?? 0);
        marker = JSON.stringify({op: "drain", id: c.marker});
      }
    }
    if (settlement) {
      // One preflighted control packet per frozen seat, only on the 4 -> 5
      // transition. Normal state updates and spectators use the data budget.
      room.pool.budget.metrics.sent++;
      room.pool.budget.metrics.bytes += size;
    } else if (!room.pool.budget.take(room, peer, room.pool.clock(), size) ||
        (marker && !room.pool.budget.take(room, peer, room.pool.clock(), marker.length))) {
      try { socket.close(1013, "Party capacity"); } catch { close(socket); }
      return;
    }
  }
  try {
    socket.send(text);
    if (marker) socket.send(marker);
  } catch { close(socket); }
}

const snapshotNames = ["entity", "attr", "clock", "wallet"];
const nextVersion = n => n % 2147483647 + 1;
function emit(peer, name, values) {
  if (!peer.ext) return;
  const update = {op: "update", name, values, epoch: peer.epoch};
  if (peer.zoneBatch && snapshotNames.includes(name)) update.seq = peer.seq = nextVersion(peer.seq);
  send(peer, update);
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
    this.missing = count;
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
    pool.budget.open(this);
    this.id = id;
    this.mode = mode;
    this.v2 = typeof id === "string";
    this.viewLimit = pool.viewerLimit;
    this.delay = mode ? 0 : 2;
    this.window = mode ? 4 : 0;
    this.min = min;
    this.max = max;
    this.rules = rules;
    this.version = 0;
    this.poses = new Set();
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
      this.pool.budget.release(record);
      this.pool.budget.bytes -= record.chunks.length * chunkSize * record.count;
      this.records.delete(record);
    }
  }

  state(p, removed, repair = false) {
    send(p, this.roomPacket(p, p.role ? p.record : this.current, removed, repair));
  }

  roomPacket(p, m, removed, repair) {
    let phase = m?.phase ?? 2;
    if (p.role && phase >= 3) phase = !p.loaded ? 3 :
      phase === 5 && p.cursor === m.through ? 5 : Math.min(4, phase);
    return {op: "room", phase,
      ...(this.v2 && {v2:1, min:this.min, max:Math.min(this.max || this.pool.matchLimit,this.pool.matchLimit),
        delay:m?.delay ?? this.delay, window:m?.window ?? this.window, audience:this.viewLimit}),
      ...(p.rosterDelta && removed !== undefined && {roster: this.version, removed}),
      ...(repair && {repair: 1}),
      ...(p.ext && {world: 1, team: p.team, archive: Number(!!this.pool.archive && !!p.account),
        persistent: Number(!!this.pool.store)}), host: Number(p === this.players[0]), self: p.seat,
      count: m?.count ?? this.players.length, mode: this.mode, rules: this.rules,
      match: m?.id ?? 0, seed: m?.seed ?? 0, map: m?.map ?? 0, error: m?.error ?? 0,
      ready: this.players.map(player => player.ready), result: phase === 5 ? m.result : 0,
      ...(this.v2 && p.role === 1 && phase >= 4 && {watchCursor: p.cursor}),
      ...(this.v2 && this.mode === 1 && !p.role && phase === 4 && {resultResume: 1}),
      ...(m?.phase === 5 && {endFrame: m.through - 1}),
      ...(phase === 4 && !p.role && {token: p.token})};
  }

  publish(removed) {
    for (const p of this.players) this.state(p, removed);
    for (const p of this.viewers) if (!p.record || p.record === this.current) this.state(p);
  }

  roster(joined, removed = 0) {
    this.warned = undefined;
    this.version = nextVersion(this.version);
    this.clearPoses();
    this.turns?.cancel();
    // Lobby seats are contiguous. Any change invalidates readiness and poses.
    this.players.forEach((p, i) => {
      p.seat = i + 1;
      p.ready = 0;
      p.pose = null;
      if (!p.rosterDelta) send(p, {op: "clear", roster: true});
    });
    this.publish(removed);
    if (this.mode !== 2) return;
    this.pool.world.reseat?.(this);
    for (const p of this.players) if (!p.rosterDelta || p === joined) this.syncWorld(p);
  }

  syncWorld(p) {
    if (!p.ext) return;
    try {
      if (!p.zoneBatch) return this.pool.world.sync(this, p, emit);
      // All entries use numeric tuples. Serialize each once, keeping the
      // header and the content together below 8 KiB even at maximum IDs.
      const pages = [];
      let content = "";
      this.pool.world.sync(this, p, emit, (target, name, values) => {
        const type = snapshotNames.indexOf(name);
        if (target !== p || type < 0) throw new Error("Invalid snapshot event");
        const row = JSON.stringify([type, ...values]);
        if (content.length + row.length + 1 > 8000) {
          pages.push(content);
          content = "";
        }
        content += (content ? "," : "") + row;
      });
      pages.push(content);
      p.seq = nextVersion(p.seq);
      for (const [page, body] of pages.entries()) {
        const header = {op: "snapshot", epoch: p.epoch, version: this.version, seq: p.seq, page, total: pages.length};
        sendEncoded(p, JSON.stringify(header).slice(0, -1) + ',"rows":[' + body + ']}');
      }
    } catch { error(p, exhausted, true); }
  }

  join(p, request) {
    if (this.rules !== request.rules || this.mode !== request.mode ||
        (!request.role && (this.min !== request.min || this.max !== request.max))) return error(p, incompatible, true);
    p.flow = this.pool.deliveryAcks && request.flow === 1;
    if (request.role) {
      if (this.viewers.size >= this.viewLimit) return error(p, full, true);
      if (this.pool.budget.viewers >= this.pool.budget.maxViewers) return error(p, exhausted, true);
      const record = request.role === 2 ? this.last : this.current;
      if (this.mode === 2 || (request.role === 2 && !record) || record?.phase === -1) return error(p, missing, true);
      // A live viewer rejoins through normal admission, never through a
      // player's resume token. Only the same simulation can keep its cursor.
      const resume = request.watchCursor !== undefined;
      if (resume && (!this.v2 || request.role !== 1 || !record || record.phase < 4 ||
          record.id !== request.match || record.seed !== request.seed || record.map !== request.map ||
          !integer(request.watchCursor, 0, record.through))) return error(p, stale, true);
      if (!this.pool.budget.audience(this, record, 1)) return error(p, exhausted, true);
      Object.assign(p, {room: this, role: request.role, seat: 0, record,
        cursor: resume ? request.watchCursor : 0, loaded: resume ? record.map : 0});
      this.viewers.add(p);
      this.pool.budget.viewers++;
      this.state(p);
      if (resume) this.pool.report?.("viewer_resume", this, p);
      return;
    }
    if (this.current || this.players.length >= Math.min(this.max || this.pool.matchLimit, this.pool.matchLimit))
      return error(p, full, true);
    Object.assign(p, {room: this, role: 0, zone: 0, epoch: 0, serial: 0,
      ext: this.mode === 2 && request.ext === 1, hybrid: this.mode === 1 && request.hybrid === 1});
    p.batch = this.pool.batch && request.batch === 1 &&
      (this.mode === 0 || (this.mode === 1 && this.pool.rollbackBatch));
    p.zoneBatch = p.ext && this.pool.snapshots && request.zoneBatch === 1;
    p.rosterDelta = p.zoneBatch && request.rosterDelta === 1;
    p.poseBatch = p.ext && this.pool.snapshots && request.poseBatch === 1;
    p.seq = 0;
    this.players.push(p);
    this.roster(p);
    for (const [key, value] of this.shared) send(p, {op: "shared", key, value});
  }

  abort(code) {
    const m = this.current;
    if (m.pending) {
      clearTimeout(m.pending.timer);
      m.pending = null;
    }
    m.phase = -1;
    this.pool.budget.release(m);
    m.routes = undefined;
    m.error = code;
    for (const p of [...this.players]) error(p, code, true);
    for (const p of this.viewers) if (p.record === m) error(p, code, true);
  }

  remove(p) {
    if (p.role) {
      if (this.viewers.delete(p)) {
        this.pool.budget.viewers--;
        this.pool.budget.audience(this, p.record, -1);
      }
    } else {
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
        if (this.players.length) this.roster(null, p.seat);
      } else if (this.current.phase === 5) this.publish();
      if (!this.players.length) {
        this.clearPoses();
        for (const v of this.viewers) if (!v.record) error(v, missing, true);
      }
    }
    this.collect();
  }

  launch(now) {
    if (this.mode === 2 || this.players.length < this.min || !this.players.every(p => p.ready)) return false;
    const m = new Match(this.players.length, this.previous, now);
    if (!this.pool.budget.reserve(this, m, chunkSize)) {
      // A parallel event can repeat launch until phase 3. Recheck capacity
      // on every request, but avoid broadcasting the same refusal every tick.
      if (this.warned === undefined || now - this.warned >= 1000) {
        this.warned = now;
        for (const player of this.players) error(player, exhausted);
      }
      return true;
    }
    this.clearPoses();
    this.warned = undefined;
    this.current = m;
    if (this.v2) Object.assign(m, {delay:this.delay, window:this.window});
    this.previous = m.id;
    m.batched = this.players.some(p => p.batch);
    m.legacy = this.players.some(p => !p.batch);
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

  // A rollback client must see predictions corrected before a slow seat
  // completes the row. Bound the work and waiting time of each partial batch.
  flush(m) {
    if (!m.pending) return;
    const {timer, inputs} = m.pending;
    clearTimeout(timer);
    m.pending = null;
    const text = JSON.stringify({op: "inputs", match: m.id, inputs});
    for (const peer of this.players) if (peer.batch) sendEncoded(peer, text);
  }

  queueInput(m, seat, frame, keys) {
    if (!m.pending) {
      const pending = m.pending = {inputs: []};
      pending.timer = setTimeout(() => {
        // A resume drains the previous batch before replacing its socket.
        if (this.current === m && m.phase === 4 && m.pending === pending) this.flush(m);
      }, batchDelay);
    }
    m.pending.inputs.push([seat, frame, keys]);
    if (m.pending.inputs.length === batchSize) this.flush(m);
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
      if (this.pool.budget.bytes + bytes > this.pool.budget.maxBytes) return this.abort(exhausted);
      this.pool.budget.allocate(m, bytes);
      m.chunks.push(new Uint8Array(bytes));
    }
    m.row(frame)[i] = keys;
    m.next[i]++;
    if (m.legacy) {
      const text = JSON.stringify({op: "input", match: m.id, seat: p.seat, frame, keys});
      for (const peer of this.players) if (!peer.batch) sendEncoded(peer, text);
    }
    if (this.mode === 1 && m.batched) this.queueInput(m, p.seat, frame, keys);
    if (frame !== m.through || --m.missing !== 0) return;
    // The last contributor has only reached frame + 1. Count the seats still
    // needed there once per row, instead of scanning the roster per input.
    m.through++;
    for (const next of m.next) if (next === m.through) m.missing++;
    m.progress = now;
    // For a complete unsent row, reuse the viewer packet. A partial batch
    // may also contain other frames and must keep its per-seat ordering.
    const pending = this.v2 && m.count >= 8 ? m.pending : null;
    const whole = pending?.inputs.length === m.count && pending.inputs.every(input => input[1] === frame);
    if (whole) {
      clearTimeout(pending.timer);
      m.pending = null;
    } else if (pending && m.missing === 1) {
      // One late seat can release several frames in the same socket read.
      // Drain them together, still bounded by batchSize and the original timer.
      if (!pending.draining) {
        pending.draining = true;
        queueMicrotask(() => {
          if (m.pending === pending) this.flush(m);
        });
      }
    } else this.flush(m);
    let text;
    const sendRow = peer => {
      text ??= JSON.stringify({...m.page(frame, m.through), live: 1});
      sendEncoded(peer, text);
    };
    if ((this.mode === 0 && m.batched) || whole) {
      for (const peer of this.players) if (peer.batch) sendRow(peer);
    }
    for (const v of this.viewers) if (v.record === m && v.live) {
      if (v.cursor !== frame) this.deliver(v);
      else {
        sendRow(v);
        v.cursor = m.through;
      }
    }
  }

  finish(p, {frame, value}, now) {
    const m = this.current;
    if (!integer(frame, 0, m.through - 1) || !integer(value)) return error(p, invalid);
    if (m.report && (m.report.frame !== frame || m.report.value !== value)) return this.abort(conflict);
    this.flush(m);
    m.report ??= {frame, value, at: now};
    p.report = true;
    this.settle(m);
  }

  settle(m) {
    // A disconnected reporter needs the same terminal decision. Keep the
    // match resumable until they return, or abort it on expiry for everyone.
    if (m.phase !== 4 || !this.players.every(player => player.report && player.socket?.readyState === 1)) return;
    const outcome = {phase: 5, result: m.report.value, through: m.report.frame + 1};
    const final = {...m, ...outcome};
    const decisions = [];
    for (const p of this.players) {
      const text = JSON.stringify(this.roomPacket(p, final));
      // A partial decision would commit one map and restore another. Keep
      // the whole match in phase 4 until every blocked seat reconnects.
      const remaining = queueLimit - encoder.encode(text).length;
      if (p.socket.bufferedAmount > remaining || (p.flow && p.connection.queued > remaining)) {
        this.pool.disconnect(p.connection);
      } else decisions.push([p, text]);
    }
    if (decisions.length !== this.players.length) return;
    Object.assign(m, outcome);
    this.pool.budget.release(m);
    m.routes = undefined;
    // Speculative input sent beyond the agreed end is not part of the replay.
    for (const v of this.viewers) if (v.record === m) v.cursor = Math.min(v.cursor, m.through);
    this.last = m;
    this.collect();
    for (const [p, text] of decisions) sendEncoded(p, text, true);
    for (const v of this.viewers) if (v.record === m) this.state(v);
  }

  resume(c, data, now) {
    const m = this.current;
    // A second drop can lose the response containing the rotated token.
    // Retry only on a disconnected seat, before acknowledgement or expiry.
    const p = this.players.find(player => player.account === c.account && (player.token === data.token ||
      (!player.connection && player.retry && player.retry.token === data.token && now < player.retry.until)));
    // A lost decision may leave the player waiting on an open socket after
    // the result is committed. Only hand back that seat's existing decision.
    const settled = this.v2 && this.mode === 1 && m?.phase === 5 && p?.report &&
      data.resultFrame === m.through - 1 && data.frame === m.through;
    if ((!settled && m?.phase !== 4) || data.match !== m.id || !p || now >= p.expires ||
        !integer(data.frame, Math.max(0, m.through - 256), m.through)) return error(c, stale, true);
    this.flush(m);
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
    if (settled) return;
    for (let f = data.frame; f < m.through; f += 128) send(p, m.page(f, Math.min(f + 128, m.through)));
    // A batched lockstep seat waits for the full row, including its own
    // echo. The resumed cursor still suppresses duplicate submissions.
    if (!p.batch || this.mode === 1) {
      const end = Math.max(...m.next);
      let inputs = [];
      for (let f = m.through; f < end; f++) {
        const row = m.row(f);
        for (let i = 0; i < m.count; i++) if (f < m.next[i]) {
          if (!p.batch) send(p, {op: "input", match: m.id, seat: i + 1, frame: f, keys: row[i]});
          else {
            inputs.push([i + 1, f, row[i]]);
            if (inputs.length === batchSize) {
              send(p, {op: "inputs", match: m.id, inputs});
              inputs = [];
            }
          }
        }
      }
      if (inputs.length) send(p, {op: "inputs", match: m.id, inputs});
    }
    send(p, {op: "resumed", next: m.next[p.seat - 1]});
    this.settle(m);
  }

  clearPoses() {
    clearTimeout(this.poseTimer);
    this.poseTimer = undefined;
    this.poses.clear();
  }

  flushPoses() {
    const zones = new Map();
    for (const p of this.poses) {
      if (!p.pose) continue;
      const {seat, x, y, dir} = p.pose;
      if (!zones.has(p.zone)) zones.set(p.zone, {rows: [], legacy: []});
      const zone = zones.get(p.zone);
      zone.rows.push([seat, x, y, dir]);
      zone.legacy.push(p.pose);
    }
    this.clearPoses();
    for (const peer of this.players) {
      const zone = zones.get(peer.zone);
      if (!zone || (zone.rows.length === 1 && zone.rows[0][0] === peer.seat)) continue;
      if (peer.poseBatch) {
        zone.text ??= JSON.stringify({op: "poses", rows: zone.rows});
        sendEncoded(peer, zone.text);
      } else for (const pose of zone.legacy) if (pose.seat !== peer.seat) send(peer, pose);
    }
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
      this.poses.delete(p);
      p.zone = value;
      p.pose = null;
      this.syncWorld(p);
    } else if (op === "pose" && integer(x) && integer(y) && integer(dir, 0, 9)) {
      if (p.pose && p.pose.x === x && p.pose.y === y && p.pose.dir === dir) return;
      p.pose = {op, seat: p.seat, x, y, dir};
      // Only render positions may be merged. Actions and state mutations
      // still arrive individually. Keep small legacy rooms immediate.
      if (this.players.length < 8) {
        const text = JSON.stringify(p.pose);
        for (const peer of this.players) if (peer !== p && peer.zone === p.zone) sendEncoded(peer, text);
        return;
      }
      this.poses.add(p);
      if (!this.poseTimer) {
        const legacy = this.players.filter(peer => !peer.poseBatch).length;
        const cost = this.players.length * (legacy + 1);
        const delay = Math.max(50, Math.ceil(3000 * cost / this.out.rate));
        this.poseTimer = setTimeout(() => this.flushPoses(), delay);
        this.poseTimer.unref?.();
      }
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
      if (values === -exhausted) return reply(-exhausted);
      if (values === null) values = this.pool.world.command(this, p, name, args, emit);
      if (values === null) return reply(-incompatible);
      if (!Array.isArray(values)) return reply(-denied);
      reply(1, values);
    } catch (cause) {
      reply(cause instanceof RangeError ? -invalid : -denied);
    }
  }

  control(p, {name, args, serial}, now) {
    const reply = status => send(p,{op:"control",serial,status});
    if (!integer(serial,1) || !Array.isArray(args) || args.length > 1 ||
        args.some(v => !integer(v,0))) return reply(-invalid);
    const m = this.current;
    const [v] = args;
    if (name === "match loaded" && integer(v,1,9999)) {
      const record = p.role ? p.record : m;
      if (!record || p.loaded || record.phase < 3) return reply(-unready);
      this.loaded(p, {match: record.id, map: v}, now);
      if (record.phase < 0 || !p.loaded) return reply(-conflict);
    } else if (p.role) return reply(-denied);
    else if (name === "match ready" && !m && integer(v,0,1)) {
      if (p.ready !== v) { p.ready = v; this.publish(); }
    } else if (this.players[0] !== p) return reply(-denied);
    else if (name === "match start" && !m && !args.length) {
      if (!this.launch(now)) return reply(-unready);
      if (!this.current) return reply(-exhausted);
    } else if (name === "match again" && m?.phase === 5 && !args.length) {
      this.current = null;
      this.roster();
      this.collect();
    } else if (!m && ["lock delay","roll window","match audience"].includes(name)) {
      if (name === "lock delay" && this.mode === 0 && integer(v,0,8)) this.delay = v;
      else if (name === "roll window" && this.mode === 1 && integer(v,1,8)) this.window = v;
      else if (name === "match audience" && integer(v,this.viewers.size,this.pool.limit)) this.viewLimit = Math.min(v,this.pool.viewerLimit);
      else return reply(-invalid);
      for (const q of this.players) q.ready = 0;
      this.publish();
    } else return reply(-unready);
    reply(1);
  }

  receive(p, data, now) {
    const m = this.current;
    if (this.v2) {
      if (data.op === "control") return this.control(p,data,now);
      if (data.op !== "route" && data.op !== "pull" && data.op !== "input" && data.op !== "finish")
        return error(p, denied);
      if (!m && !p.role) return;
    }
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
      if (this.mode === 2 && (data.op === "zone" || data.op === "resync")) {
        // Switching repeatedly to the same zone must not amplify small
        // requests into unbounded, per-player snapshots.
        p.credit = Math.min(6, (p.credit ?? 6) + Math.max(0, now - (p.changed ?? now)) / 500);
        if (p.credit < 1) return error(p, exhausted, true);
        p.credit--;
        p.changed = now;
        if (data.op === "resync") {
          if (!p.zoneBatch || data.epoch !== p.epoch) return error(p, stale);
          this.state(p, 0, true);
          return this.syncWorld(p);
        }
      }
      if (data.op === "ready" && integer(data.value, 0, 1)) {
        if (p.ready === data.value) return;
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
  constructor({limit = 32, maxBytes = 32 * 1024 * 1024, clock = Date.now, store, world, archive,
    batch = true, rollbackBatch = true, snapshots = true, deliveryAcks = false, traffic, mapLimits, budget, report} = {}) {
    this.report = report;
    this.deliveryAcks = deliveryAcks;
    this.batch = batch;
    this.rollbackBatch = rollbackBatch;
    this.snapshots = snapshots;
    this.budget = budget ?? new PartyBudget({...traffic, maxBytes});
    this.limit = limit;
    this.matchLimit = Math.min(limit, this.budget.perMatch);
    this.viewerLimit = Math.min(limit, this.budget.perRoomViewers);
    this.clock = clock;
    this.store = store;
    this.world = world ?? createWorld({clock});
    this.archive = archive;
    this.rooms = new Map();
    this.connections = new Set();
    this.domains = new Domains(this,send,sendEncoded,mapLimits);
    this.recordSessions = new Map();
    this.recordCount = 0;
  }

  get bytes() { return this.budget.bytes; }

  connect(id, socket, account = "", team = 0, grant) {
    if (!integer(id, 1, 999999)) return close(socket);
    const c = {id, socket, account, team, grant, seen: this.clock(), budget: 240};
    if (this.budget.connected >= this.budget.maxConnections) {
      this.budget.metrics.rejected++;
      return error(c, exhausted, true);
    }
    // Count authenticated sockets before link, including idle handshakes.
    // Keep at least half the pool available for interactive sessions.
    if (grant?.records) {
      const count = this.recordSessions.get(account) ?? 0;
      if (!account || grant.scope !== "records") return error(c, denied, true);
      if (count >= 2 || this.recordCount >= 256) return error(c, exhausted, true);
      this.recordSessions.set(account, count + 1);
      this.recordCount++;
    }
    this.connections.add(c);
    this.budget.connected++;
    if (!this.timer) {
      this.timer = setInterval(() => this.sweep(), 1000);
      this.timer.unref?.();
    }
    socket.addEventListener("message", ({data}) => {
      if (this.connections.has(c)) this.receive(c, data);
    });
    socket.addEventListener("close", event => this.disconnect(c, false, "socket_close", event.code));
    socket.addEventListener("error", () => this.disconnect(c, false, "socket_error"));
  }

  disconnect(c, leave = false, reason = "disconnect", closeCode) {
    if (!this.connections.delete(c)) return;
    this.budget.connected--;
    if (c.grant?.records) {
      const count = this.recordSessions.get(c.account) - 1;
      if (count) this.recordSessions.set(c.account, count);
      else this.recordSessions.delete(c.account);
      this.recordCount--;
    }
    const p = c.member;
    if (p?.scope) this.domains.leave(p);
    else if (p?.room && p.connection === c) {
      if ((p.role ? p.record : p.room.current)?.phase === 4) this.report?.(reason, p.room, p, closeCode);
      p.connection = p.socket = null;
      if (!leave && !p.role && p.room.current?.phase === 4) p.expires = this.clock() + 10000;
      else p.room.remove(p);
    }
    close(c.socket);
    if (!this.connections.size && !this.rooms.size && !this.domains.receipts.size) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  sweep() {
    const now = this.clock();
    for (const c of this.connections) {
      if (now - c.seen >= (c.member ? 15000 : 5000)) this.disconnect(c, false, "heartbeat_timeout");
    }
    if (!this.store) this.world.tick();
    this.domains.tick(now);
    for (const room of this.rooms.values()) {
      room.turns?.tick(now);
      const m = room.current;
      if (m && ((m.phase === 3 && now - m.progress >= 30000) ||
          (m.phase === 4 && now - (m.report?.at ?? m.progress) >= 30000))) {
        this.report?.(m.report ? "settlement_timeout" : m.phase === 3 ? "load_timeout" : "input_timeout", room);
        room.abort(timeout);
      }
      for (const p of [...room.players]) {
        if (m?.phase === -1 && p.connection) this.disconnect(p.connection, true);
        else if (p.expires && (now >= p.expires || m?.phase !== 4)) {
          if (m?.phase === 4) this.report?.("resume_timeout", room, p);
          room.remove(p);
        }
      }
    }
    if (!this.connections.size && !this.rooms.size && !this.domains.receipts.size) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  receive(c, text) {
    const now = this.clock();
    c.budget = Math.min(240, c.budget + Math.max(0, now - c.seen) * 0.12) - 1;
    if (c.budget < 0) return this.disconnect(c, true, "input_rate");
    if (typeof text !== "string" || text.length > 2048) return this.disconnect(c, true, "invalid_packet");
    const size = /[\u0080-\uffff]/.test(text) ? encoder.encode(text).length : text.length;
    if (size > 2048) return this.disconnect(c, true);
    this.budget.metrics.received++;
    this.budget.metrics.receivedBytes += size;
    let data;
    try { data = JSON.parse(text); } catch { return this.disconnect(c, true); }
    if (!data || typeof data.op !== "string") return this.disconnect(c, true);
    if (data.op === "leave") return this.disconnect(c, true, "leave");
    if (c.member) {
      c.seen = now;
      // The Kai worker waits for the resume response before sending again.
      c.member.retry = null;
      if (data.op === "ping") return send(c, {op: "pong"});
      if (data.op === "ack" && c.member.flow) {
        if (c.waiting && c.marker === data.id) {
          c.queued -= c.waiting;
          c.waiting = 0;
        }
        return;
      }
      if (c.member.scope) {
        if (!this.domains.receive(c.member,data,now)) this.disconnect(c,true);
        return;
      }
      return c.member.room.receive(c.member, data, now);
    }
    if (this.budget.admissionPaused && data.op !== "resume" && data.op !== "resume2") {
      this.budget.metrics.rejected++;
      return error(c, exhausted, true);
    }
    if (data.op === "link") {
      if (c.grant?.expires !== undefined && now >= c.grant.expires) return error(c,denied,true);
      const status = this.domains.attach(c,data.scope);
      if (status < 0) error(c,-status,true);
      return;
    }
    const v2 = data.op === "match2" || data.op === "resume2";
    if (v2 && !integer(data.mode,0,1)) return error(c,invalid,true);
    if (v2 && c.grant && c.account && !c.grant.scope) return error(c,denied,true);
    if (c.grant?.scope && (!v2 || c.grant.scope !== (data.mode ? "roll" : "lock"))) return error(c,denied,true);
    const key = v2 ? (data.mode ? "roll/" : "lock/") + c.id : c.id;
    if (v2) data.op = data.op === "match2" ? "join" : "resume";
    const room = this.rooms.get(key);
    // Bind the entire session (including async commands and CAS) before
    // constructing a room, reading its state or rotating a resume token.
    if (c.grant && ((c.grant.expires !== undefined && now >= c.grant.expires) ||
        (c.grant.rules !== undefined && c.grant.rules !== (data.op === "resume" ? room?.rules : data.rules))))
      return error(c, denied, true);
    if (data.op === "resume") {
      if (!room) return error(c, missing, true);
      return room.resume(c, data, now);
    }
    const {kind, mode, min, max, role, rules} = data;
    if (data.op !== "join" || !integer(kind, 0, 2) || !integer(mode, 0, 2) ||
        !integer(role, 0, 2) || !integer(min, 1) || !integer(max, 0) ||
        (max && min > max) || !integer(rules, 0)) return error(c, invalid, true);
    if (min > this.matchLimit) return error(c, exhausted, true);
    if (!room && (kind === 2 || role)) return error(c, missing, true);
    if (room && (kind === 1 || !room.players.length)) return error(c, full, true);
    if (!room && this.rooms.size + this.domains.rooms.size >= 128) return error(c, exhausted, true);
    let target = room;
    if (!target) {
      try { target = new PartyRoom(this, key, data); }
      catch { return error(c, exhausted, true); }
      this.rooms.set(key, target);
    }
    const member = {connection: c, socket: c.socket, account: c.account, team: c.team};
    target.join(member, data);
    if (member.room) c.member = member;
  }
}
