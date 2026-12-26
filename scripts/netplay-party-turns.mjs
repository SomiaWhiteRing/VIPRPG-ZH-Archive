// Mode 2 ordered actions. The relay binds an action to its socket's seat,
// and consumes a turn number even for rejection. No old ballot can decide a
// later action. A membership change cancels the round before seats are reused.
export class Turns {
  constructor(room, emit) {
    this.room = room;
    this.emit = emit;
    this.id = 0;
    this.enabled = 0;
  }

  broadcast(name, values) {
    for (const p of this.room.players) this.emit(p, name, values);
  }

  advance(seat, now) {
    this.pending = null;
    this.seat = seat;
    this.deadline = this.seconds ? now + this.seconds * 1000 : 0;
    if (this.id >= 999999) {
      this.enabled = 0;
      this.seat = 0;
    } else if (this.enabled) this.id++;
    this.broadcast("turn", [this.id, this.seat, this.enabled]);
  }

  finish(status, result, now) {
    const {id, seat, pending} = this;
    this.broadcast("event", [id, seat, pending?.[2] ?? 0, pending?.[3] ?? 0, result, status]);
    this.advance(status === -2 ? 0 : seat % this.room.players.length + 1, now);
    return [id, status];
  }

  cancel() {
    if (!this.enabled) return;
    this.enabled = 0;
    return this.finish(-2, 0, 0);
  }

  tick(now) {
    if (this.enabled && this.deadline && now >= this.deadline) this.finish(-1, 0, now);
  }

  command(p, name, args, now) {
    this.tick(now);
    const [a, b, c, d] = args;
    const host = p === this.room.players[0];
    if (name === "turns") {
      if (!host || args.length !== 4 || a < 0 || a > 2 || this.id >= 999999) return false;
      if (!a) { this.cancel(); return []; }
      if (this.enabled || b < 0 || b > 3600 || c > d ||
          this.room.players.length < this.room.min || this.room.players.some(q => !q.ext)) return false;
      this.enabled = a; // 1 asks the host, 2 validates and commits immediately.
      this.seconds = b;
      this.low = c;
      this.high = d;
      this.advance(1, now);
      return [this.id];
    }
    if (name !== "act" && name !== "decide") return null;
    if (args.length !== 3 || !this.enabled || a !== this.id) return false;
    if (name === "act") {
      if (this.pending || p.seat !== this.seat || b < this.low || b > this.high) return false;
      this.pending = [a, p.seat, b, c];
      if (this.enabled === 2) return this.finish(1, c, now);
      this.emit(this.room.players[0], "request", this.pending);
      return [a, 0];
    }
    if (!host || !this.pending || (b !== 0 && b !== 1)) return false;
    return this.finish(b ? 1 : 0, b ? c : 0, now);
  }
}
