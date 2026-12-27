// Independent memberships share a service budget, never a roster or a reply slot.
import {randomUUID} from "node:crypto";
import {Turns} from "./netplay-party-turns.mjs";
import {createRealms} from "./netplay-party-realms.mjs";

const int = (n, min = 0, max = 2147483647) => Number.isInteger(n) && n >= min && n <= max;
const value = n => int(n, -2147483648);
const sizes = new Map(Object.entries({
  "map enter": 5, "map go": 2, "map pose": 3, "map say": 1, "map tell": 2, "map cas": 3, "map leave": 0,
  "table open": 4, "table create": 4, "table join": 4, "table host": 3, "table auto": 3, "table play": 3,
  "table judge": 3, "table end": 0, "table leave": 0,
}));
const transient = new Set(["map pose", "map tell", "map say"]);
const tracked = new Set(["map cas", "table play", "table judge", "world loot", "world hit", "world cas", "raid cas",
  "build publish", "notes post", "notes erase", "notes flag", "rank submit", "ghost publish"]);

// Only the host supplies hard limits. Client capacities remain admission
// preferences for that client, including in old projects without a profile.
const entries = (object, max) => {
  if (!object || typeof object !== "object" || Array.isArray(object) ||
      Object.keys(object).length > max) throw new TypeError("Invalid map limits");
  return Object.entries(object);
};

function policies(config, limit) {
  const result = new Map();
  for (const [key, entry] of entries(config, 1024)) {
    if (!/^[1-9]\d{0,5}$/.test(key) || entries(entry, 4).some(([field]) =>
      !["capacity", "zoneCapacity", "zones", "rules"].includes(field))) throw new TypeError("Invalid map policy");
    const {capacity = limit, zoneCapacity = capacity, zones = {}, rules} = entry;
    if (!int(capacity, 1, limit) || !int(zoneCapacity, 1, capacity) || (rules !== undefined && !int(rules)))
      throw new RangeError("Invalid map capacity or version");
    const caps = new Map();
    for (const [id, max] of entries(zones, 256)) {
      if (!/^(0|[1-9]\d{0,5})$/.test(id) || !int(max, 1, capacity)) throw new RangeError("Invalid zone limit");
      caps.set(Number(id), max);
    }
    result.set(Number(key), {capacity, zoneCapacity, caps, rules});
  }
  return result;
}

class Channel {
  constructor(scope, limit, emit, policy) {
    this.scope = scope;
    this.limit = limit;
    this.emit = emit;
    this.players = [];
    this.policy = policy;
    this.zones = new Map();
    this.empty = new Map();
    this.shared = new Map();
    this.generation = 0;
    this.changed = new Set();
    if (scope === "table") this.turns = new Turns(this, (p, name, values) => {
      if (name === "turn") values = [...values, this.turns.seconds ?? 0];
      emit(p, name, values);
    });
  }

  info(p, removed = 0) {
    // Preserve the advertised values for clients using the same project.
    // If someone with different preferences arrives, never send a crowd
    // greater than the last limit seen by the existing Web client.
    if (this.players.length > p.roomCap) p.roomCap = this.limit;
    if (p.area.members.size > p.zoneCap) p.zoneCap = Math.min(p.roomCap, p.area.max);
    const values = [p.seat, this.players.length, p.area.members.size, p.zone, this.generation, p.zoneCap, p.roomCap];
    if (removed) values.push(removed);
    this.emit(p, "info", values);
  }

  roster(removed) {
    this.generation = this.generation % 999999 + 1;
    this.players.forEach((p, i) => {
      p.seat = i + 1;
      if (this.turns) this.emit(p, "info", [p.seat, this.players.length, Number(!i), Number(!!this.turns.enabled)]);
      else this.info(p, removed);
    });
  }

  release(p, now) {
    if (!p.area) return;
    p.area.members.delete(p);
    if (!p.area.members.size) this.empty.set(p.zone, now + 10000);
  }

  sweep(now) {
    // Empty zones carry no game state. Re-entry unlinks their expiry.
    for (const [zone, expires] of this.empty) {
      if (now < expires) break;
      this.empty.delete(zone);
      this.zones.delete(zone);
    }
  }

  move(p, zone, cap, now) {
    if (!int(zone, 0, 999999) || !int(cap, 1, Math.max(p.requested, p.roomCap))) return [-5];
    if (p.area && p.zone === zone) return [1];
    const next = this.zones.get(zone);
    const max = this.policy?.caps.get(zone) ?? this.policy?.zoneCapacity ?? this.limit;
    const admitted = Math.min(max, cap);
    if (next && next.members.size >= admitted) return [-2];
    if (!next && this.zones.size >= 256 && !this.empty.size && p.area?.members.size !== 1) return [-10];
    const moves = Math.min(5, (p.moves ?? 5) + Math.max(0, now - (p.moved ?? now)) / 500);
    if (moves < 1) return [-10];
    p.moves = moves - 1;
    p.moved = now;
    this.release(p, now);
    this.empty.delete(zone);
    if (!next && this.zones.size >= 256) {
      // Reclaim one idle slot immediately under pressure, never a live zone.
      const oldest = this.empty.keys().next().value;
      this.empty.delete(oldest);
      this.zones.delete(oldest);
    }
    p.zoneCap = admitted;
    p.area = next ?? {max, members: new Set()};
    p.area.members.add(p);
    this.zones.set(zone, p.area);
    p.zone = zone;
    p.pose = null;
    this.changed.delete(p);
    return [1];
  }

  poses(peers, batch) {
    for (let i = 0; i < batch.length; i += 512) {
      const page = batch.length <= 512 ? batch : batch.slice(i, i + 512);
      for (const p of peers) this.emit(p, "poses", page);
    }
  }

  // Only the entering seat needs a snapshot. Do not force a pending pose
  // flush in other zones or reset their message queues on every transfer.
  snapshot(p) {
    const batch = [];
    for (const q of p.area.members) if (q.pose) batch.push(q.seat, ...q.pose);
    this.poses([p], batch);
  }

  transfer(p, previous) {
    const left = [previous.members.size, p.seat];
    for (const q of previous.members) this.emit(q, "crowd", left);
    const joined = [p.area.members.size, 0];
    for (const q of p.area.members) if (q !== p) {
      if (joined[0] > q.zoneCap) this.info(q);
      else this.emit(q, "crowd", joined);
    }
    this.info(p);
    this.snapshot(p);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const updates = new Map();
    for (const p of this.changed) {
      if (!updates.has(p.area)) updates.set(p.area, []);
      updates.get(p.area).push(p.seat, ...p.pose);
    }
    this.changed.clear();
    for (const [area, batch] of updates) this.poses(area.members, batch);
  }

  leave(p, now) {
    if (!p.joined) return;
    this.turns?.cancel();
    this.release(p, now);
    this.changed.delete(p);
    this.players.splice(this.players.indexOf(p), 1);
    p.joined = false;
    p.area = p.pose = null;
    this.roster(p.seat);
    if (!this.players.length) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.shared.clear();
      this.zones.clear();
      this.empty.clear();
      this.rules = undefined;
    }
  }

  command(p, op, args, now) {
    if (sizes.get(op) !== args.length) return [-5];
    const [a,b,c,d,e] = args;
    const table = this.turns;
    if (["table open","table create","table join","map enter"].includes(op)) {
      if (p.joined) return [-6];
      const min = table ? b : 1, max = table && !c ? this.limit : c, rules = table ? d : b;
      if (p.id !== a || !int(min, 1) || !int(max, min) || !int(rules)) return [-5];
      if (p.grant?.rules !== undefined && rules !== p.grant.rules) return [-4];
      if (min > this.limit) return [-10];
      if (!table) {
        p.requested = max;
        p.roomCap = Math.min(max, this.limit);
        if (this.players.length >= p.roomCap) return [-2];
        const moved = this.move(p,d,e,now);
        if (moved[0] !== 1) return moved;
      } else if (this.players.length) {
        if (op === "table create" || table.enabled || this.players.length >= this.max) return [-2];
        if (rules !== this.rules || c !== this.requested || min !== this.min) return [-3];
      } else {
        if (op === "table join") return [-1];
        Object.assign(this, {min, max: Math.min(max,this.limit), requested:c, rules});
      }
      p.joined = p.ext = true;
      this.players.push(p);
      this.roster();
      if (!table) this.snapshot(p);
      if (this.shared.size) this.emit(p, "keys", [...this.shared].flat());
      return [1];
    }
    if (!p.joined) return [-6];
    if (op.endsWith(" leave")) {
      this.leave(p, now);
      return [1];
    }
    if (table) {
      const mode = {"table host": 1, "table auto": 2, "table end": 0}[op];
      const action = op === "table play" ? "act" : op === "table judge" ? "decide" : "turns";
      const data = mode === 0 ? [0,0,0,0] : mode ? [mode,...args] : args;
      return table.command(p,action,data,now) ? [1] : [-4];
    }
    if (op === "map go") {
      const previous = p.area;
      const result = this.move(p,a,b,now);
      if (previous !== p.area) this.transfer(p,previous);
      return result;
    }
    if (op === "map pose") {
      if (!int(c,0,9)) return [-5];
      if (p.pose && args.every((v,i) => p.pose[i] === v)) return [1];
      p.pose = args;
      this.changed.add(p);
      if (!this.timer) {
        this.timer = setTimeout(() => this.flush(),50);
        this.timer.unref?.();
      }
    } else if (op === "map cas") {
      if (!int(a,0,999999)) return [-5];
      const prior = this.shared.get(a) ?? 0;
      if (prior !== b) return [1,0,prior];
      if (c && !this.shared.has(a) && this.shared.size >= 256) return [-10];
      if (c) this.shared.set(a,c); else this.shared.delete(a);
      const change = [a,c];
      for (const q of this.players) this.emit(q,"keys",change);
      return [1,1,c];
    } else {
      const local = op === "map say";
      if (!local && !int(a,0,this.players.length)) return [-5];
      const message = [p.seat, local ? a : b];
      if (!local && a) this.emit(this.players[a - 1], "message", message);
      else for (const q of local ? p.area.members : this.players) this.emit(q, "message", message);
    }
    return [1];
  }
}

export class Domains {
  constructor(pool, send, sendEncoded, mapLimits = {}) {
    this.policies = policies(mapLimits, pool.limit);
    this.pool = pool;
    this.send = send;
    this.rooms = new Map();
    this.receipts = new Map();
    // The same immutable update can reach every member of a zone. Keep
    // only the last encoding, never an unbounded per-session cache.
    let previous, kind, encoded;
    this.emit = (p, name, values) => {
      if (values !== previous || kind !== name) {
        previous = values;
        kind = name;
        encoded = JSON.stringify({op:"update",name,values});
      }
      sendEncoded(p,encoded);
    };
    const options = {clock:pool.clock, limit:pool.limit, zoneLimit:pool.budget.perZone, emit:this.emit};
    this.realms = pool.store?.realms?.(options) ?? createRealms(options);
    this.records = pool.store?.records;
  }

  attach(c, scope) {
    const {grant,id,socket,account,team} = c;
    if (!["map","table","realm","records"].includes(scope)) return -3;
    if (grant && account && !grant.scope) return -4;
    if (grant?.scope && grant.scope !== scope) return -4;
    if (scope === "records" && !(this.records && grant?.records)) return -4;
    if (scope !== "records" && grant?.records) return -4;
    const key = scope + "/" + id;
    let room = this.rooms.get(key);
    if (!room) {
      if (this.rooms.size + this.pool.rooms.size >= 128) return -10;
      room = {pool:this.pool,key,connected:0};
      this.pool.budget.open(room);
      if (scope === "table") room.channel = new Channel(scope,this.pool.matchLimit,this.emit);
      if (scope === "map") {
        room.versions = new Map();
        room.policy = this.policies.get(id) ?? {
          zoneCapacity: Math.min(this.pool.limit, this.pool.budget.perZone), caps: new Map(),
        };
        room.occupants = 0;
      }
      this.rooms.set(key,room);
    }
    room.connected++;
    const p = c.member = {room,scope,id,account,team,grant,socket,connection:c,flow:this.pool.deliveryAcks,
      serial:0,token:randomUUID()};
    this.send(p,{op:"linked",token:p.token});
    return 1;
  }

  mapLeave(p, now) {
    if (!p.channel) return;
    p.channel.leave(p, now);
    if (!p.channel.players.length) p.room.versions.delete(p.version);
    p.room.occupants--;
    p.channel = null;
  }

  mapCommand(p, name, args, now) {
    const room = p.room;
    if (name === "map enter") {
      if (p.joined) return [-6];
      const rules = args[1], capacity = room.policy?.capacity ?? this.pool.limit;
      if (room.policy?.rules !== undefined && rules !== room.policy.rules) return [-3];
      if (room.occupants >= capacity) return [-2];
      // Versions have separate rosters and keys but share the same seat and
      // traffic budgets. An arbitrary first join cannot select the version.
      const channel = room.versions.get(rules) ?? new Channel("map", capacity, this.emit, room.policy);
      const result = channel.command(p, name, args, now);
      if (result[0] === 1) {
        p.channel = channel;
        p.version = rules;
        room.versions.set(rules, channel);
        room.occupants++;
      }
      return result;
    }
    if (!p.channel) return [-6];
    if (name === "map leave") {
      if (args.length) return [-5];
      this.mapLeave(p, now);
      return [1];
    }
    return p.channel.command(p, name, args, now);
  }

  dispatch(p,name,args,now) {
    const domain = name.split(" ")[0];
    if (p.scope === "map" && domain === "map") return this.mapCommand(p,name,args,now);
    if (p.room.channel && domain === p.scope) return p.room.channel.command(p,name,args,now);
    if (p.scope === "realm" && ["raid","world","build"].includes(domain)) {
      if (p.grant?.scope && !p.grant.init && name.startsWith("build ")) return [-4];
      return this.realms.command(p,name,args);
    }
    if (p.scope === "records" && ["notes","rank","ghost"].includes(domain)) return this.records.command(p,name,args);
    return [-3];
  }

  receive(p,data,now) {
    const {name,args,serial} = data;
    if (data.op !== "call" || !int(serial,1) || serial !== p.serial + 1 ||
        typeof name !== "string" || name.length > 32 || !Array.isArray(args) ||
        args.length > (name === "ghost chunk" ? 164 : 6) || !args.every(value)) return false;
    p.serial = serial;
    // A departing seat may already have been assigned to somebody else
    // while a direct message was in flight. Never retarget it.
    if (p.scope === "map" && name === "map tell" && args[0] && data.generation !== p.channel?.generation) return true;
    let result;
    try {
      if (name === "check") {
        const receipt = this.receipts.get(data.token);
        const outcome = receipt && receipt.expires > now && receipt.account === p.account && receipt.key === p.room.key &&
          receipt.rules === p.grant?.rules && receipt.team === p.team && receipt.results.get(args[0]);
        result = outcome ? [1,...outcome] : [-11];
      } else {
        result = this.dispatch(p,name,args,now);
      }
    } catch { result = [-10]; }
    if (!Array.isArray(result)) result = [-5];
    if (tracked.has(name)) {
      let receipt = this.receipts.get(p.token);
      if (!receipt) {
        if (this.receipts.size >= 2048) this.receipts.delete(this.receipts.keys().next().value);
        receipt = {results:new Map(),key:p.room.key,account:p.account,rules:p.grant?.rules,team:p.team};
        this.receipts.set(p.token,receipt);
      }
      receipt.expires = now + 60000;
      if (receipt.results.size >= 128) receipt.results.delete(receipt.results.keys().next().value);
      receipt.results.set(serial,result);
    }
    if (!transient.has(name)) this.send(p,{op:"answer",serial,result});
    return true;
  }

  leave(p) {
    const room = p.room;
    if (room.versions) this.mapLeave(p, this.pool.clock());
    else if (room.channel) room.channel.leave(p, this.pool.clock());
    else if (p.scope === "records") this.records.leave(p);
    else this.realms.leave(p);
    if (!--room.connected) this.rooms.delete(room.key);
  }

  tick(now) {
    for (const room of this.rooms.values()) {
      room.channel?.turns?.tick(now);
      if (room.versions) for (const channel of room.versions.values()) channel.sweep(now);
    }
    this.realms.tick(now);
    for (const [key,receipt] of this.receipts) if (now >= receipt.expires) this.receipts.delete(key);
  }
}
