// One pool can host multiple concurrent rounds and retain older replays.
// Use both packet and byte limits. Socket bufferedAmount alone is not
// available on all WebSocket implementations used by the relay.
const MiB = 1024 * 1024;
const seatRate = 6000;
const seatBandwidth = MiB;
const target = 78;
export class Traffic {
  constructor(rate, bandwidth) {
    this.rate = rate;
    this.bandwidth = bandwidth;
    this.packets = rate * 2;
    this.bytes = bandwidth * 2;
  }

  take(now, size) {
    if (this.at !== now) {
      const elapsed = Math.min(2, Math.max(0, now - (this.at ?? now)) / 1000);
      this.at = now;
      this.packets = Math.min(2 * this.rate, this.packets + elapsed * this.rate);
      this.bytes = Math.min(2 * this.bandwidth, this.bytes + elapsed * this.bandwidth);
    }
    if (this.packets < 1 || this.bytes < size) return false;
    this.packets--;
    this.bytes -= size;
    return true;
  }
}

export class PartyBudget {
  constructor({roomRate = 100000, roomBandwidth = 8 * MiB, rate = 256000, bandwidth = 20 * MiB} = {}) {
    for (const limit of [roomRate, roomBandwidth, rate, bandwidth]) {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid party traffic limit");
    }
    this.shared = new Traffic(rate, bandwidth);
    this.roomRate = roomRate;
    this.roomBandwidth = roomBandwidth;
    this.reserved = this.rate = this.bandwidth = 0;
    this.metrics = {received: 0, receivedBytes: 0, sent: 0, bytes: 0, limited: 0, rejected: 0};
  }

  open(room) {
    room.out = new Traffic(this.roomRate, this.roomBandwidth);
    // Throttle spectators independently before they can starve live seats.
    room.audience = new Traffic(this.roomRate / 4, this.roomBandwidth / 4);
  }

  take(room, member, now, size) {
    const local = member.out ??= new Traffic(seatRate, seatBandwidth);
    if (!local.take(now, size) || (member.role && !room.audience.take(now, size)) ||
        !room.out.take(now, size) || !this.shared.take(now, size)) {
      this.metrics.limited++;
      return false;
    }
    this.metrics.sent++;
    this.metrics.bytes += size;
    return true;
  }

  reserve(room, match, chunkSize) {
    const n = match.count;
    // Don't count on rollback packets arriving together. Budget the
    // unbatched case, and leave 30% headroom above 60 frames per second.
    const rows = room.players.filter(p => room.mode === 0 && p.batch).length;
    const packets = (n - rows) * n;
    const viewers = [...room.viewers].filter(v => !v.record).length;
    const viewerBytes = target * (80 + 4 * n);
    const rate = target * (packets + rows + viewers);
    const bandwidth = target * packets * 80 + (rows + viewers) * viewerBytes;
    const bytes = Math.ceil(216000 / chunkSize) * chunkSize * n;
    if ((packets && (target * n > seatRate || target * n * 80 > seatBandwidth)) ||
        (rows && viewerBytes > seatBandwidth) ||
        target * viewers > room.audience.rate || viewerBytes * viewers > room.audience.bandwidth ||
        rate > this.roomRate || this.rate + rate > this.shared.rate ||
        bandwidth > this.roomBandwidth || this.bandwidth + bandwidth > this.shared.bandwidth ||
        room.pool.bytes + this.reserved + bytes > room.pool.maxBytes) {
      this.metrics.rejected++;
      return false;
    }
    this.reserved += bytes;
    this.rate += rate;
    this.bandwidth += bandwidth;
    match.reservation = {bytes, rate, bandwidth, viewers, viewerBytes};
    return true;
  }

  // Replay readers only use bounded pull pages. A new live observer also
  // needs a full-rate stream until the round ends, even when joining late.
  audience(room, match, change) {
    const active = match?.reservation;
    if (!active) return true;
    const {viewerBytes, viewers} = active;
    if (change > 0 && (target * (viewers + 1) > room.audience.rate ||
        viewerBytes * (viewers + 1) > room.audience.bandwidth ||
        active.rate + target > this.roomRate || active.bandwidth + viewerBytes > this.roomBandwidth ||
        this.rate + target > this.shared.rate || this.bandwidth + viewerBytes > this.shared.bandwidth)) {
      this.metrics.rejected++;
      return false;
    }
    active.viewers += change;
    active.rate += change * target;
    this.rate += change * target;
    active.bandwidth += change * viewerBytes;
    this.bandwidth += change * viewerBytes;
    return true;
  }

  allocate(match, bytes) {
    match.reservation.bytes -= bytes;
    this.reserved -= bytes;
  }

  release(match) {
    if (!match.reservation) return;
    const {bytes, rate, bandwidth} = match.reservation;
    this.reserved -= bytes;
    this.rate -= rate;
    this.bandwidth -= bandwidth;
    match.reservation = undefined;
  }
}
