// The relay owns the two seats and the terminal decision. Directory clients
// only consume a confirmed input prefix; they never join route selection.
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";

const maxFrames = 216001; // same inclusive upper bound as the replay reader
const keyPattern = /^[0-9a-f]{24}$/;
const send = (socket, message) => {
  if (socket?.readyState === 1) socket.send("watch:" + JSON.stringify(message));
};

function parseMessage(text) {
  try { return JSON.parse(text.slice(6)); } catch { return null; }
}

function readGyokuroArena(start, match) {
  if (!start || start.seed !== match || !Number.isInteger(start.map) ||
      ![1, 6, 7, 8, 9, 11, 12, 13, 14, 15, 19].includes(start.map) ||
      !Array.isArray(start.fighters) || start.fighters.length !== 2 ||
      !start.fighters.every(n => Number.isInteger(n) && n >= 1 && n <= 19 && n !== 16) ||
      ![1, 2, 3].includes(start.rounds)) return;
  return {seed: match, map: start.map, fighters: start.fighters, rounds: start.rounds};
}

function validRandomState(start) {
  if (!Number.isInteger(start.maniacSeed) || typeof start.rng !== "string" || start.rng.length > 8192) return false;
  // Kai Web serializes the 624 words of its standard random engine. An
  // incomplete state would leave prepare_local with no playable timeline.
  const words = start.rng.split(" ");
  return words.length === 624 && words.every(word => /^\d{1,10}$/.test(word) && Number(word) <= 0xffffffff);
}

function readStart(start, match, readArena) {
  const arena = readArena(start, match);
  if (!arena || !validRandomState(start)) return;
  return {...arena, maniacSeed: start.maniacSeed, rng: start.rng, blind: start.blind === true};
}

// A player sends one byte per frame. A viewer receives the same two bytes
// (including the round signal bit) as a stored replay. Both directions use
// [match, first, check count, checks at multiples of 60, ...inputs], LE.
class Feed {
  constructor(match, seats, audience, readArena) {
    this.readArena = readArena;
    this.match = match;
    this.seats = seats;
    this.players = seats.map(s => ({...s.identity}));
    this.audience = audience;
    this.tracks = seats.map(() => ({next: 0, checks: []}));
    this.next = 0;
    for (const client of audience) {
      client.next = 0;
      client.started = false;
      client.late = false;
    }
    if (audience.size) this.request();
  }

  request(only) {
    if (this.finished) return;
    this.publishing = true;
    for (const [index, seat] of this.seats.entries()) {
      if (only && seat.member !== only) continue;
      const track = this.tracks[index];
      send(seat.member.socket, {op: "publish", match: this.match, first: track.next, header: !!track.start, rounds: true});
    }
  }

  subscribe(client, resume) {
    clearTimeout(this.idle);
    if (this.finished && !this.completed) return;
    client.next = resume?.match === this.match && Number.isInteger(resume.next) &&
      resume.next >= 0 && resume.next <= this.next ? resume.next : 0;
    client.started = client.next > 0;
    client.late = client.advanced && !resume;
    if (!this.publishing && !this.finished) this.request();
    this.deliver(client);
    if (this.finished) send(client.socket, {op: "end", match: this.match, terminal: this.terminal});
  }

  unsubscribe(disconnected) {
    if (this.audience.size || this.finished) return;
    // Keep collecting the tail through a directory reconnect. Deliberately
    // leaving the spectator seat still stops uploads after one second.
    this.idle = setTimeout(() => this.pause(), disconnected ? 15000 : 1000);
  }

  pause() {
    if (!this.publishing) return;
    this.publishing = false;
    for (const seat of this.seats) send(seat.member.socket, {op: "publish"});
  }

  header(seat, message) {
    if (this.finished || message.match !== this.match) return;
    const track = this.tracks[this.seats.indexOf(seat)];
    if (!track || track.start) return;
    track.start = readStart(message.start, this.match, this.readArena);
    if (!track.start) return this.close();
    if (this.tracks.every(t => t.start)) {
      const [first, second] = this.tracks;
      if (JSON.stringify(first.start) !== JSON.stringify(second.start)) return this.close();
      this.start = first.start;
    }
  }

  round(seat, message) {
    if (!this.publishing || this.finished || message.match !== this.match || !message.round) return;
    const track = this.tracks[this.seats.indexOf(seat)];
    const {frame, first, second, maniacSeed, rng} = message.round;
    if (!track?.start || !Number.isInteger(frame) || frame <= (track.round?.frame ?? 0) || frame >= maxFrames ||
        ![first, second].every(n => Number.isInteger(n) && n >= 0 && n < track.start.rounds) ||
        first + second <= (track.round?.first ?? 0) + (track.round?.second ?? 0) ||
        !validRandomState(message.round)) return;
    track.round = {frame, first, second, maniacSeed, rng};
    const [a, b] = this.tracks;
    if (a.round && b.round && JSON.stringify(a.round) === JSON.stringify(b.round)) this.anchor = a.round;
  }

  inputs(seat, data) {
    if (!this.publishing || data.length < 13 || data.readUInt32LE(0) !== this.match) return;
    const track = this.tracks[this.seats.indexOf(seat)];
    if (!track?.start) return;
    const first = data.readUInt32LE(4), n = data.readUInt32LE(8);
    const offset = 12 + n * 4, count = data.length - offset, end = first + count;
    if (count < 1 || count > 1024 || end > maxFrames ||
        n !== Math.ceil(end / 60) - Math.ceil(first / 60) || (first === 0 && data[offset] !== 0)) return this.close();
    if (first !== track.next) return this.request(seat.member);
    track.inputs ??= Buffer.alloc(maxFrames);
    data.copy(track.inputs, first, offset);
    for (let i = 0; i < n; ++i) track.checks[Math.ceil(first / 60) + i] = data.readUInt32LE(12 + i * 4);
    track.next = end;
    const [a, b] = this.tracks;
    const through = Math.min(a.next, b.next, this.terminal ? this.terminal[0] + 1 : maxFrames);
    if (through <= this.next) return;
    for (let i = Math.ceil(this.next / 60); i < Math.ceil(through / 60); ++i)
      if (a.checks[i] !== b.checks[i]) return this.close();
    this.next = through;
    for (const client of this.audience) this.deliver(client);
    if (this.terminal && this.next > this.terminal[0]) this.close(true);
  }

  deliver(client) {
    const socket = client.socket;
    if (!this.start || socket?.readyState !== 1 || client.next >= this.next) return;
    if (!client.started) {
      const round = client.late ? this.anchor : undefined;
      if (round) {
        if (this.next <= round.frame) return;
        client.next = round.frame;
      }
      send(socket, {op: "begin", match: this.match, start: this.start, players: this.players, round});
      client.started = true;
    }
    const [a, b] = this.tracks;
    while (client.next < this.next) {
      if (socket.bufferedAmount > 128 * 1024) {
        // Only the directory subscription reconnects. Never backpressure a seat.
        socket.close(1013);
        return;
      }
      const first = client.next, end = Math.min(this.next, first + 4096);
      const start = Math.ceil(first / 60), n = Math.ceil(end / 60) - start;
      const packet = Buffer.alloc(12 + n * 4 + (end - first) * 2);
      packet.writeUInt32LE(this.match, 0);
      packet.writeUInt32LE(first, 4);
      packet.writeUInt32LE(n, 8);
      for (let i = 0; i < n; ++i) packet.writeUInt32LE(a.checks[start + i], 12 + i * 4);
      for (let i = first, j = 12 + n * 4; i < end; ++i) {
        packet[j++] = a.inputs[i];
        packet[j++] = b.inputs[i];
      }
      socket.send(packet);
      client.next = end;
    }
  }

  finish(decision) {
    if (this.finished) return;
    this.terminal = [decision.frame, decision.first, decision.second];
    if (this.next > decision.frame) this.close(true);
    else if (!this.publishing) this.close();
    else this.deadline = setTimeout(() => this.close(), 10000);
  }

  close(completed = false) {
    if (this.finished) return;
    this.finished = true;
    this.completed = completed;
    clearTimeout(this.idle);
    clearTimeout(this.deadline);
    this.pause();
    for (const client of this.audience) {
      if (client.started) send(client.socket, {op: "end", match: this.match,
        terminal: completed ? this.terminal : undefined});
      client.next = 0;
      client.started = false;
    }
    // The last batch and the decision can straddle a directory reconnect.
    // Retain only a completed match, and only for the reconnect window.
    if (completed) {
      setTimeout(() => {
        this.completed = false;
        this.tracks = [];
      }, 15000).unref?.();
    } else this.tracks = [];
  }
}

// Membership lives longer than a particular pair of seats. A directory
// connection may observe one room, or publish for its own seat, never both.
export class SpectatorRoom {
  constructor(room, refreshAudience, readArena = readGyokuroArena) {
    this.readArena = readArena;
    this.room = room;
    this.refreshAudience = refreshAudience;
    this.admission = Symbol();
    this.instance = randomUUID();
    this.viewers = new Set();
    this.wins = new Map();
    this.stage = 0;
    this.format = 2;
    this.pair = 0;
    this.phase = "waiting";
  }

  get enabled() {
    return [...this.room.seats].every(seat => seat.member && seat.finishSync);
  }

  state(seat = null, switched = false) {
    const seats = [...this.room.seats];
    return {op: "state", id: this.room.id, instance: this.instance, pair: this.pair,
      seat: seat ? seats.indexOf(seat) + 1 : 0, modern: this.enabled, switched,
      phase: this.phase, stage: this.stage, format: this.format, count: this.viewers.size,
      players: seats.map(s => s.identity), ready: seats.map(s => !!s.prepared),
      wins: seats.map(s => this.wins.get(s.member?.key) ?? 0)};
  }

  sync(switched = false) {
    for (const seat of this.room.seats)
      if (seat.member) send(seat.socket, this.state(seat, switched));
    const snapshot = this.state();
    for (const client of this.viewers) send(client.socket, snapshot);
  }

  crowd() {
    for (const seat of this.room.seats) {
      if (seat.member) send(seat.member.socket, {op: "crowd", instance: this.instance, count: this.viewers.size});
    }
  }

  audienceChanged() {
    this.crowd();
    const snapshot = this.state();
    for (const viewer of this.viewers) send(viewer.socket, snapshot);
    this.refreshAudience(this.room.pool);
  }

  lock() {
    // Invalidate disconnected viewers' resume grants without changing the
    // room identity, player connections, or the room's win records.
    this.admission = Symbol();
    if (!this.viewers.size) return;
    for (const viewer of this.viewers) {
      viewer.room = undefined;
      send(viewer.socket, {op: "closed"});
    }
    this.viewers.clear();
    this.feed?.unsubscribe(false);
    this.crowd();
  }

  pairChanged(switched = false) {
    this.feed?.close();
    this.feed = undefined;
    this.phase = "waiting";
    ++this.pair;
    for (const seat of this.room.seats) seat.prepared = false;
    this.sync(switched);
  }

  add(seat) {
    if (seat.member) {
      // The admission socket and the directory can finish connecting in
      // either order. Register a new membership only after admission.
      seat.member.pool.members.set(seat.member.key, seat.member);
      this.viewers.delete(seat.member);
      seat.member.room = this;
      seat.member.seat = seat;
    }
    this.pairChanged();
  }

  remove(seat, switched) {
    const client = seat.member;
    if (client) {
      client.seat = undefined;
      if (switched) this.viewers.add(client);
      else client.room = undefined;
      release(client);
    }
    this.pairChanged(switched);
    if (switched) send(seat.socket, this.state(null, true));
    if (!this.room.seats.size) {
      for (const watcher of this.viewers) {
        send(watcher.socket, {op: "closed"});
        watcher.room = undefined;
      }
      this.viewers.clear();
    }
  }

  watch(client, resume) {
    client.room = this;
    this.viewers.add(client);
    client.next = 0;
    client.started = false;
    this.audienceChanged();
    if (resume?.match && (resume.match !== this.feed?.match || this.feed.finished && !this.feed.completed))
      send(client.socket, {op: "end", match: resume.match});
    if (this.phase === "battle" || (resume?.match && resume.match === this.feed?.match))
      this.feed?.subscribe(client, resume);
  }

  exit(client, disconnected = false) {
    if (!this.viewers.delete(client)) return;
    client.room = undefined;
    this.feed?.unsubscribe(disconnected);
    this.audienceChanged();
  }

  // A seat is usable before route negotiation ends. Keep preparation
  // reversible until both players and the input transport are ready.
  selectIfReady() {
    if (this.phase !== "waiting" || !this.room.route || this.room.route === "pending" ||
        this.room.seats.size !== 2 || ![...this.room.seats].every(s => s.prepared)) return false;
    this.phase = "select";
    for (const seat of this.room.seats) seat.arena = undefined;
    return true;
  }

  preview(seat, data) {
    if (this.phase !== "select" || data.pair !== this.pair || seat.arena) return;
    const seed = data.start?.seed;
    if (!Number.isInteger(seed) || seed <= 0 || seed > 0x7fffffff) return;
    seat.arena = this.readArena(data.start, seed);
    const [a, b] = this.room.seats;
    if (!a.arena || !b?.arena || JSON.stringify(a.arena) !== JSON.stringify(b.arena)) return;
    // Only reveal the final arena once both players have locked in, including blind picks.
    for (const viewer of this.viewers) {
      if (viewer.advanced) send(viewer.socket, {op: "preview", instance:this.instance, pair:this.pair, start:a.arena});
    }
  }

  command(seat, text, bench) {
    if (!seat.member || !this.enabled || this.phase !== "waiting" || text.length > 256) return;
    const data = parseMessage(text);
    if (data?.pair !== this.pair) return;
    const seats = [...this.room.seats];
    if (data.op === "bench") {
      if (!seat.prepared && seats.length === 2 && seat.member.socket && seats.every(s => s.socket)) bench();
      else send(seat.socket, this.state(seat));
      return;
    }
    if (data.op !== "setup" || typeof data.ready !== "boolean") return;
    if (seats[0] === seat && !seat.prepared) {
      if (!Number.isInteger(data.stage) || data.stage < 0 || data.stage > 11 ||
          !Number.isInteger(data.format) || data.format < 1 || data.format > 6) return;
      this.stage = data.stage;
      this.format = data.format;
    }
    seat.prepared = data.ready;
    this.selectIfReady();
    this.sync();
  }

  start(match) {
    if (!this.enabled) return;
    this.feed?.close();
    this.phase = "battle";
    this.feed = new Feed(match, [...this.room.seats], this.viewers, this.readArena);
    this.sync();
  }

  finish(match, decision) {
    const feed = this.feed;
    // Mixed pairs may use the finish protocol without a spectator feed.
    // Keep the participating member's win when the legacy opponent leaves.
    if (decision.status === 1 && decision.first !== decision.second) {
      const seats = feed?.seats ?? [...this.room.seats];
      const winner = seats[decision.first > decision.second ? 0 : 1].member;
      if (winner) this.wins.set(winner.key, (this.wins.get(winner.key) ?? 0) + 1);
    }
    if (feed?.match !== match || this.phase !== "battle") return;
    if (decision.status === 1) feed.finish(decision);
    else feed.close();
    for (const seat of this.room.seats) seat.prepared = false;
    this.phase = "waiting";
    this.sync();
  }
}

function release(client) {
  if (!client.socket && !client.seat && !client.timeout) client.pool.members.delete(client.key);
}

export function seatMember(target, key) {
  if (!keyPattern.test(key ?? "")) return;
  const {pool, account} = target;
  pool.members ??= new Map();
  const client = pool.members.get(key) ?? {key, pool, account};
  if (client.seat || client.account?.userId !== account?.userId) return;
  if (client.room && client.room.room.id !== target.roomId) return;
  return client;
}

export function watchDirectoryClient(socket, target, stale) {
  const {pool} = target;
  pool.members ??= new Map();
  let client;
  const disconnect = () => {
    if (client?.socket !== socket) return;
    client.socket = undefined;
    if (client.room && !client.seat) {
      client.previous = client.room.admission;
      client.room.exit(client, true);
      client.timeout = setTimeout(() => {
        client.timeout = undefined;
        release(client);
      }, 15000);
    }
    release(client);
  };
  if (socket.addEventListener) socket.addEventListener("close", disconnect);
  else socket.on("close", disconnect);
  return (payload, binary) => {
    if (binary) {
      if (client?.socket === socket && client.seat) client.room.feed?.inputs(client.seat, payload);
      return;
    }
    const data = parseMessage(payload);
    if (!client && data?.op === "bind" && typeof data.key === "string" && keyPattern.test(data.key)) {
      const account = target.account;
      client = pool.members.get(data.key) ?? {key: data.key, pool, account};
      if (client.account?.userId !== account?.userId) { client = undefined; return; }
      client.account = account;
      client.advanced = data.advanced === true;
      clearTimeout(client.timeout);
      client.timeout = undefined;
      pool.members.set(data.key, client);
      client.socket = socket;
      send(socket, {op: "hello"});
      if (client.seat) {
        client.room.crowd();
        if (client.room.feed?.publishing) client.room.feed.request(client);
      }
      return;
    }
    if (!client || client.socket !== socket || !data) return;
    if (client.seat) {
      if (data.op === "head") client.room.feed?.header(client.seat, data);
      if (data.op === "arena") client.room.preview(client.seat, data);
      if (data.op === "round") client.room.feed?.round(client.seat, data);
      return;
    }
    if (data.op === "exit") {
      client.room?.exit(client);
      client.previous = undefined;
      send(socket, {op: "closed"});
      return;
    }
    if (data.op !== "join" && data.op !== "resume") return;
    const room = pool.rooms.get(data.id);
    const reject = reason => send(socket, {op: "rejected", reason});
    if (!room || stale(room) || room.watch.instance !== data.instance) return reject("closed");
    const resume = data.op === "resume" && (client.previous === room.watch.admission || client.room === room.watch);
    if (!resume) {
      if (!room.watch.enabled) return reject("closed");
      if (room.password.enabled && data.code !== room.password.code)
        return reject(data.code ? "password_incorrect" : "password_required");
      // The previous membership expired. Drop its local input driver even
      // if the unlocked room itself is still open for a fresh subscription.
      if (data.op === "resume" && Number.isInteger(data.match))
        send(socket, {op: "end", match: data.match});
    }
    if (client.room && client.room !== room.watch) client.room.exit(client);
    client.previous = undefined;
    room.watch.watch(client, resume ? data : null);
  };
}
