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

class Channel {
  constructor(scope, limit, emit) {
    this.scope = scope;
    this.limit = limit;
    this.emit = emit;
    this.players = [];
    this.zones = new Map();
    this.shared = new Map();
    this.generation = 0;
    this.changed = new Set();
    if (scope === "table") this.turns = new Turns(this, (p, name, values) => {
      if (name === "turn") values = [...values, this.turns.seconds ?? 0];
      emit(p, name, values);
    });
  }

  info(p, removed = 0) {
    const values = [p.seat, this.players.length, p.area.members.size, p.zone, this.generation, p.area.max, this.max];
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

  move(p, zone, cap, now) {
    if (!int(zone, 0, 999999) || !int(cap, 1, this.max)) return [-5];
    const next = this.zones.get(zone);
    if (next && next.max !== cap) return [-3];
    if (p.area && p.zone === zone) return [1];
    if (next && next.members.size >= cap) return [-2];
    if (!next && this.zones.size >= 256) return [-10];
    const moves = Math.min(5, (p.moves ?? 5) + Math.max(0, now - (p.moved ?? now)) / 500);
    if (moves < 1) return [-10];
    p.moves = moves - 1;
    p.moved = now;
    p.area?.members.delete(p);
    p.area = next ?? {max: cap, members: new Set()};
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
    for (const q of p.area.members) if (q !== p) this.emit(q, "crowd", joined);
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

  leave(p) {
    if (!p.joined) return;
    this.turns?.cancel();
    p.area?.members.delete(p);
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
      if (this.players.length) {
        if (op === "table create" || table?.enabled || this.players.length >= this.max) return [-2];
        if (rules !== this.rules || c !== this.requested || min !== this.min) return [-3];
      } else {
        if (op === "table join") return [-1];
        Object.assign(this, {min, max: Math.min(max,this.limit), requested:c, rules});
      }
      if (!table) {
        const moved = this.move(p,d,e,now);
        if (moved[0] !== 1) return moved;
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
      this.leave(p);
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
  constructor(pool, send, sendEncoded) {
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
    const options = {clock:pool.clock, limit:pool.limit, emit:this.emit};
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
      if (scope === "map" || scope === "table") room.channel = new Channel(scope,this.pool.limit,this.emit);
      this.rooms.set(key,room);
    }
    room.connected++;
    const p = c.member = {room,scope,id,account,team,grant,socket,connection:c,flow:this.pool.deliveryAcks,
      serial:0,token:randomUUID()};
    this.send(p,{op:"linked",token:p.token});
    return 1;
  }

  dispatch(p,name,args,now) {
    const domain = name.split(" ")[0];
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
    if (p.scope === "map" && name === "map tell" && args[0] && data.generation !== p.room.channel.generation) return true;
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
    if (room.channel) room.channel.leave(p);
    else if (p.scope === "records") this.records.leave(p);
    else this.realms.leave(p);
    if (!--room.connected) this.rooms.delete(room.key);
  }

  tick(now) {
    for (const room of this.rooms.values()) room.channel?.turns?.tick(now);
    this.realms.tick(now);
    for (const [key,receipt] of this.receipts) if (now >= receipt.expires) this.receipts.delete(key);
  }
}
