import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, STATUS_CODES } from "node:http";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { startRouteSelection } from "./netplay-route-selection.mjs";
import { parseNetplayDiagnostic } from "./netplay-diagnostics.mjs";
import { parseIceStats } from "./netplay-ice-stats.mjs";
import { createMatchRecording } from "./netplay-recording.mjs";
import { createMatchFinish } from "./netplay-finish.mjs";
import { createRoomPassword, parseJoinPassword, parseRoomPassword } from "./netplay-room-password.mjs";
import { roomProfile } from "./netplay-session.mjs";
import { seatMember, SpectatorRoom, watchDirectoryClient } from "./netplay-spectators.mjs";
import { PartyPool } from "./netplay-party.mjs";
import { PartyBudget } from "./netplay-party-budget.mjs";

const { WebSocket, WebSocketServer } = createRequire(import.meta.url)("ws");
const origin = process.env.NETPLAY_SITE_ORIGIN ?? "https://staging.viprpg.org";
const toyOrigin = "https://www.bilibilitoy.com";
const toyPaths = (process.env.NETPLAY_TOY_SPACE_PATH ?? "").split(",").map(Number);
const turnHost = process.env.NETPLAY_TURN_HOST ?? "netplay-hk-staging.viprpg.org";
const defaultAvatar = "/icon/alex.png";
const spacePathId = Number(process.env.NETPLAY_SPACE_PATH ?? process.env.NETPLAY_ARCHIVE_VERSION);
const spacePathIds = [spacePathId];
if (process.env.NETPLAY_NEXT_SPACE_PATH) spacePathIds.push(Number(process.env.NETPLAY_NEXT_SPACE_PATH));
const gyokuroV12Path = Number(process.env.NETPLAY_GYOKURO_V12_PATH);
if (process.env.NETPLAY_GYOKURO_V12_PATH) spacePathIds.push(gyokuroV12Path);
if (process.env.NETPLAY_EXTRA_SPACE_PATHS) spacePathIds.push(...process.env.NETPLAY_EXTRA_SPACE_PATHS.split(",").map(Number));
const identityKey = process.env.NETPLAY_HK_IDENTITY_KEY;
const turnKey = process.env.NETPLAY_HK_TURN_SECRET;
const port = Number(process.env.NETPLAY_PORT ?? 8787);
if (spacePathIds.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(spacePathIds).size !== spacePathIds.length) {
  throw new Error("Configure distinct positive integers for the netplay space paths");
}

const profiles = JSON.parse(process.env.NETPLAY_SPACE_PROFILES ?? "{}");
if (!profiles || Array.isArray(profiles) || typeof profiles !== "object" ||
    Object.entries(profiles).some(([key, game]) => !spacePathIds.includes(Number(key)) ||
      String(Number(key)) !== key || typeof game !== "string" || !game)) {
  throw new Error("Invalid NETPLAY_SPACE_PROFILES");
}
const profileByPath = new Map(spacePathIds.map(id =>
  [id, roomProfile(profiles[id] ?? (id === gyokuroV12Path || toyPaths.includes(id) ? "gyokuro" : undefined))]));
function createPools(id) {
  return Object.fromEntries(
    [["relay"], ["direct"], ["turn", 3478], ["turn443", 443], ["auto"]].map(([mode, turnPort]) =>
      [mode, { id, mode, turnPort, rooms: new Map(), directory: new Map() }]),
  );
}
const spaces = new Map(spacePathIds.map(id => [id, createPools(id)]));
const toySpaces = new Map([...spaces].filter(([id]) => toyPaths.includes(id)));
const wss = new WebSocketServer({ noServer: true, maxPayload: 64, perMessageDeflate: false });
const rtcWss = new WebSocketServer({ noServer: true, maxPayload: 50_000, perMessageDeflate: false });
const partyWss = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });
// One allowance per process, shared by fixed and dynamic spaces and all
// route modes. Leave headroom on the shared host for duels, HTTPS and TURN.
const partyBudget = new PartyBudget({
  maxConnections: 48, maxMatches: 2, perMatch: 8, perRoomViewers: 2, maxViewers: 4, perZone: 8,
  maxBytes: 8 * 1024 ** 2, rate: 16000, bandwidth: 2 * 1024 ** 2,
  roomRate: 8000, roomBandwidth: 1024 ** 2, background: true,
});
const partyPaths = new Set();
const monthLimit = Number(process.env.NETPLAY_PARTY_MONTH_GIB ?? 0) * 1024 ** 3;
const usagePath = process.env.STATE_DIRECTORY && process.env.STATE_DIRECTORY + "/party-usage.json";
const monthKey = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
let usage = {month: monthKey(), bytes: 0};
let lastMeter = 0, savedBytes = 0;
let meterReady = false;
try {
  if (!Number.isSafeInteger(monthLimit) || monthLimit < 0 || (monthLimit && !usagePath))
    throw new Error("Missing or invalid party budget configuration");
  if (monthLimit && existsSync(usagePath)) {
    const prior = JSON.parse(readFileSync(usagePath, "utf8"));
    if (!Number.isSafeInteger(prior.bytes) || prior.bytes < 0) throw new Error("Invalid party usage counter");
    if (prior.month === usage.month) usage.bytes = savedBytes = prior.bytes;
  }
  meterReady = true;
} catch {
  // A meter fault must not bring down the existing two-seat relay.
  partyBudget.admissionPaused = true;
  console.error("Party admissions paused: cannot initialize monthly counter");
}

function meterParties() {
  if (!meterReady) return;
  const {receivedBytes, bytes, received, sent} = partyBudget.metrics;
  // Accounting estimate, not a provider bill. Include both directions and
  // a framing allowance. Rotation follows the site's UTC+8 calendar.
  const total = receivedBytes + bytes + 100 * (received + sent);
  const month = monthKey();
  if (month !== usage.month) usage = {month, bytes: 0};
  usage.bytes += total - lastMeter;
  lastMeter = total;
  partyBudget.admissionPaused = monthLimit > 0 && usage.bytes >= monthLimit * 0.9;
  if (monthLimit && usage.bytes >= monthLimit) {
    // Long-lived map and table sessions need not end on their own. Leave
    // already admitted matches and their recovery window intact.
    for (const path of partyPaths) {
      const pool = path.parties;
      for (const c of pool.connections) {
        if (!c.member || c.member.room?.current?.reservation) continue;
        pool.disconnect(c, true);
      }
    }
  }
  if (!monthLimit || usage.bytes === savedBytes) return;
  try {
    writeFileSync(usagePath + ".tmp", JSON.stringify(usage), {mode: 0o600});
    renameSync(usagePath + ".tmp", usagePath);
    savedBytes = usage.bytes;
  } catch (error) {
    partyBudget.admissionPaused = true;
    console.error("Cannot save party usage", error.code);
  }
}
meterParties();
setInterval(meterParties, 30000).unref();
process.on("exit", meterParties);
process.once("SIGTERM", () => process.exit(0));

setInterval(() => {
  for (const path of partyPaths) {
    const pool = path.parties;
    if (pool.connections.size || pool.rooms.size || pool.domains.receipts.size || !pool.domains.realms.idle) continue;
    pool.domains.realms.close();
    pool.world.close();
    path.parties = undefined;
    partyPaths.delete(path);
  }
  for (const [id, modes] of spaces) {
    if (!profileByPath.has(id) && Object.values(modes).every(p => !p.parties && !p.rooms.size && !p.directory.size))
      spaces.delete(id);
  }
}, 10000).unref();

const heartbeatIntervalMs = 5_000;
const heartbeatHideMs = 10_000;
const heartbeatTimeoutMs = 15_000;
const iceServers = [{ urls: [
  "stun:85.189.41.214:3478", "stun:85.189.41.214:443",
  "stun:[2001:df1:7880:6::953]:3478", "stun:[2001:df1:7880:6::953]:443",
  "stun:stun.hitv.com:3478", "stun:stun.cloudflare.com:3478", "stun:stun.nextcloud.com:443",
] }];

function route(request) {
  if (!URL.canParse(request.url, origin)) return;
  const url = new URL(request.url, origin);
  const match = /^\/api\/netplay\/v1\/([1-9]\d*)\/(?:(direct|turn|turn443|auto)\/)?(?:identity\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\/)?(?:rtc\/)?(rooms|[1-9]\d{0,5})$/.exec(url.pathname);
  if (!match) return;
  const [, spacePath, modePool = "relay", payload, signature, target] = match;
  const pathId = Number(spacePath);
  if (!Number.isSafeInteger(pathId)) return;
  const guest = url.searchParams.get("guest");
  const guestId = /^[0-9a-f]{4}$/.test(guest ?? "") ? guest : randomBytes(2).toString("hex");
  let identity = {
    name: "访客 " + guestId,
    avatar: defaultAvatar,
  };
  let account;
  if (payload) {
    if (!identityKey) return;
    const actual = Buffer.from(signature, "base64url");
    const expected = createHmac("sha256", identityKey).update(payload).digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return;
    const [expires, signedSpacePath, name, avatar, userId, workId, , spaceId, ruleset, source] =
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (signedSpacePath !== pathId || expires <= Date.now()) return;
    if (name) identity = { name, avatar };
    account = { userId, workId, spaceId, ruleset, toy: source === "toy" };
  }
  // Only fixed paths accept unsigned legacy clients. Check every request,
  // including after another player has already opened the dynamic lobby.
  if (!profileByPath.has(pathId)) {
    if (!Number.isSafeInteger(account?.spaceId) || account.spaceId < 1 ||
        pathId !== 1_000_000 + account.spaceId || account.toy) return;
    if (!spaces.has(pathId)) spaces.set(pathId, createPools(pathId));
  }
  const pool = spaces.get(pathId)[modePool];
  if (pool.turnPort && !turnKey) return;
  const agent = request.headers["user-agent"] ?? "";
  const recording = url.searchParams.get("recording");
  return {
    directory: target === "rooms",
    party: url.searchParams.get("kaiParty") === "1",
    spectate: url.searchParams.get("watch") === "1",
    roomId: Number(target),
    mode: url.searchParams.get("mode"),
    roomAccess: url.searchParams.get("roomAccess") === "1",
    pool,
    rtc: url.searchParams.get("rtcResume") === "1",
    routeSelection: url.searchParams.get("routeSelection") === "1",
    routeRecheck: url.searchParams.get("routeRecheck") === "2",
    routeInputMirror: url.searchParams.get("routeInputMirror") === "1",
    routeRecovery: url.searchParams.get("routeRecovery") === "1",
    routeInputAssist: url.searchParams.get("routeInputAssist") === "1",
    inputStats: url.searchParams.get("inputStats") === "1",
    inputProtocol: url.searchParams.get("inputProtocol") === "1" ? 1 : 0,
    diagnostics: url.searchParams.get("diagnostics") === "1",
    routeIceDiagnostics: url.searchParams.get("routeIceDiagnostics") === "1",
    platform: /Android/i.test(agent) ? "android" : /Windows/i.test(agent) ? "windows" : /iPhone|iPad/i.test(agent) ? "ios" : "other",
    resume: url.searchParams.get("resume"),
    identity: payload && account?.userId !== null ? identity : { ...identity, guest: guestId },
    account,
    recording: identityKey && (recording === "1" || recording === "2") ? Number(recording) : 0,
    finishSync: url.searchParams.get("finishSync") === "1",
  };
}

function isStale(room) {
  return room.route !== "webrtc" && [...room.seats].some(seat =>
    seat.socket?.readyState !== WebSocket.OPEN || Date.now() - seat.lastPong >= heartbeatHideMs);
}

function listRooms({ rooms }) {
  return [...rooms].filter(([, room]) => !isStale(room))
    .map(([id, room]) => ({ id, players: [...room.seats].map(seat => seat.identity), locked: room.password.enabled,
      ...(room.watch.enabled && { watch: room.watch.instance, count: room.watch.viewers.size }) }));
}

function send(socket, data) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(data);
}

function sendRoute(seat, message) {
  send(seat.socket, "route:" + JSON.stringify(message));
}

function sendRoomSettings(room) {
  const settings = "room:settings:" + JSON.stringify(room.password);
  for (const seat of room.seats) if (seat.roomAccess) send(seat.socket, settings);
}

function turnIceServers(roomId, index, turnPort, startedAt) {
  const username = `${Math.floor(startedAt / 1000) + 7200}:gyokuro-${roomId}-${index + 1}-${randomBytes(6).toString("hex")}`;
  return [{
    urls: [
      `turn:${turnHost}:${turnPort}?transport=udp`,
      `turn:[2001:df1:7880:6::953]:${turnPort}?transport=udp`,
    ],
    username, credential: createHmac("sha1", turnKey).update(username).digest("base64"),
  }];
}

function publishDirectory(pool) {
  clearTimeout(pool.crowdTimer);
  pool.crowdTimer = undefined;
  const { directory } = pool;
  const rooms = listRooms(pool);
  for (const [socket, identity] of directory) {
    send(socket, JSON.stringify({ rooms, identity, online: directory.size }));
  }
}

// Coalesce audience changes on the directory connection. Changes to seats
// or passwords already publish a fresh directory immediately.
function refreshAudience(pool) {
  pool.crowdTimer ??= setTimeout(() => publishDirectory(pool), 250);
}

// Replace the signed presentation on this connection only. Never change an
// existing participant ID, match grants, route negotiation or input channels.
function updateToyIdentity(text, pool, identity, account) {
  if (!account?.toy || !toySpaces.has(pool.id) || !text.startsWith("toy:profile:")) return false;
  const target = route({ url: text.slice("toy:profile:".length), headers: {} });
  if (target?.pool !== pool || !target.directory || !target.account?.toy ||
      target.account.workId !== account.workId || target.account.spaceId !== account.spaceId ||
      target.account.ruleset !== account.ruleset ||
      (account.userId !== null && target.account.userId !== account.userId)) return true;
  account.userId = target.account.userId;
  delete identity.guest;
  Object.assign(identity, target.identity);
  publishDirectory(pool);
  return true;
}

function watchDirectory(socket, target) {
  const { pool, identity, account } = target;
  const watch = target.spectate && watchDirectoryClient(socket, target, isStale);
  const { directory } = pool;
  directory.set(socket, identity);
  // Browsers answer control frames even when the game isn't polling the lobby.
  let lastPong = Date.now();
  socket.on("pong", () => { lastPong = Date.now(); });
  const heartbeat = setInterval(() => {
    if (Date.now() - lastPong >= heartbeatTimeoutMs) {
      socket.terminate();
    } else if (socket.readyState === WebSocket.OPEN) {
      socket.ping();
    }
  }, heartbeatIntervalMs);
  socket.on("message", (data, binary) => {
    if (watch && (binary || data.toString("utf8", 0, 6) === "watch:"))
      return watch(binary ? data : data.toString(), binary);
    if (binary) return;
    const message = data.toString();
    if (message === "directory:ping") send(socket, "directory:pong");
    else updateToyIdentity(message, pool, identity, account);
  });
  socket.on("close", () => {
    clearInterval(heartbeat);
    directory.delete(socket);
    publishDirectory(pool);
  });
  publishDirectory(pool);
}

function selectRoute(room, route, reason, choice) {
  if (room.seats.size !== 2) return;
  clearTimeout(room.negotiation?.timer);
  room.route = route;
  room.turnPort = choice?.turnPort;
  room.activeSelection = choice && { round: choice.round, path: choice.path, backup: choice.backup,
    inputAssist: choice.inputAssist, ready: choice.ready };
  const seats = [...room.seats];
  if (choice?.path === "direct" && room.inputProtocol === 1 && seats.every(s => s.routeRecovery))
    room.activeSelection.directRescue = true;
  const details = room.negotiation && {
    negotiationStartedAt: room.negotiation.startedAt,
    negotiationMs: Date.now() - room.negotiation.startedAt,
    seats: seats.map(seat => ({ platform: seat.platform, signals: seat.signals, milestones: seat.milestones })),
  };
  const turnPort = choice?.turnPort ?? room.pool.turnPort;
  const connected = route === "webrtc";
  const loggedRoute = turnPort ? "hong_kong_turn_udp" : route;
  console.log(JSON.stringify({ event: "netplay_route", archiveVersionId: room.pool.id, roomId: room.id,
    route: loggedRoute, reason, inputProtocol: connected || choice?.backup || choice?.inputAssist ? room.inputProtocol : 0,
    iceDiagnostics: seats.map(seat => seat.diagnostics && seat.routeIceDiagnostics),
    ...(turnPort && { connected, turnPort }), ...details, ...choice }));
  if (room.pool.turnPort && !connected) {
    leave(room, seats[1], "turn_unavailable");
    return;
  }
  for (const [index, seat] of seats.entries()) {
    if (connected || choice?.backup) {
      renewHeartbeat(room, seat);
      seat.resumeToken ??= randomBytes(24).toString("base64url");
      send(seat.socket, "room:resume:" + seat.resumeToken);
    }
    if (choice) sendRoute(seat, { type: "commit", ...room.activeSelection });
    else send(seat.socket, connected ? "rtc:webrtc" : "rtc:websocket");
    if (reason !== "faster_direct_after_match") send(seat.socket, String(3 + index));
  }
  if (room.watch.selectIfReady()) room.watch.sync();
}

function canResumeControl(room) {
  return room?.route === "webrtc" ||
    (room?.activeSelection?.backup && [...room.seats].every(seat => !seat.backupClosed));
}

function forwardMatchReady(room) {
  const ready = room.ready;
  if (ready?.size !== 2) return;
  const [first, second] = room.seats;
  if (first.socket?.readyState !== WebSocket.OPEN || second.socket?.readyState !== WebSocket.OPEN) return;
  room.ready = undefined;
  const packet = ready.get(first);
  if (packet.equals(ready.get(second)) && promoteDirect(room, [packet.readInt32LE(0), packet.readInt32LE(8)])) return;
  send(first.socket, ready.get(second));
  send(second.socket, ready.get(first));
}

function cancelRecheck(room) {
  if (!room.recheck) return;
  const { round } = room.recheck;
  clearTimeout(room.recheck.expiry);
  room.recheck.stop();
  room.recheck = undefined;
  for (const seat of room.seats) sendRoute(seat, { type: "keep", round });
}

function promoteDirect(room, ready) {
  const check = room.recheck;
  if (!check?.choice) return false;
  clearTimeout(check.expiry);
  room.selection = check;
  room.recheck = undefined;
  selectRoute(room, "webrtc", "faster_direct_after_match", { ...check.choice, ready });
  return true;
}

function recheckDirect(room, match, phase) {
  const seats = [...room.seats];
  if (room.pool.mode !== "auto" || room.activeSelection?.path === "direct" ||
      seats.length !== 2 || !seats.every(seat => seat.routeRecheck && seat.rtc && seat.socket?.readyState === WebSocket.OPEN)) return;
  // TURN-only exchanges match-ready packets peer to peer. Its safe handoff is at finish.
  if (phase === "end" && promoteDirect(room)) return;
  if (room.recheck) return;
  const round = room.lastRound = Math.max(Date.now(), (room.lastRound ?? 0) + 1);
  const paths = [{ id: "relay" }, { id: "direct", iceServers }];
  room.recheck = startRouteSelection({
    round, seats, paths: paths.map(path => path.id), send: sendRoute, inputProtocol: room.inputProtocol,
    report(details) {
      console.log(JSON.stringify({ event: "netplay_route_probe", archiveVersionId: room.pool.id, roomId: room.id,
        round, match, recheck: true, ...details }));
    },
    commit(path, measurements) {
      if (!seats.every(seat => seat.socket?.readyState === WebSocket.OPEN)) return cancelRecheck(room);
      // Both accepted the candidate. Keep the gameplay transport until the next normal
      // two-player ready or finish barrier. Neither barrier waits for this callback.
      room.recheck.choice = { round, path, measurements, match };
      // Drop idle candidates. In a long match, refresh in the background so that the
      // next handoff still compares recent measurements.
      room.recheck.expiry = setTimeout(() => {
        cancelRecheck(room);
        const playing = room.finish.playingMatch;
        if (playing) recheckDirect(room, playing, "refresh");
      }, 60_000);
    },
    fail: () => cancelRecheck(room),
  });
  for (const [index, seat] of seats.entries()) sendRoute(seat, {
    type: "recheck", round, match, offer: index === 0, paths, inputProtocol: room.inputProtocol,
  });
}

function resetRoomRoute(room) {
  cancelRecheck(room);
  clearTimeout(room.negotiation?.timer);
  room.selection?.stop();
  room.selection = room.activeSelection = undefined;
  room.turnPort = undefined;
  room.ready = room.negotiation = room.route = undefined;
  room.finish.reset();
}

function rtcFailed(room, reporter) {
  const peer = [...room.seats].find(seat => seat !== reporter);
  if (!peer) return;
  if (!peer.socket) {
    leave(room, peer, "rtc_peer_disconnected");
    return;
  }
  // A data-channel error identifies a failed path, not which player left.
  resetRoomRoute(room);
  room.watch.pairChanged();
  room.route = "hong_kong_websocket";
  for (const seat of room.seats) {
    seat.resumeToken = undefined;
    renewHeartbeat(room, seat);
    send(seat.socket, "room:route-ended");
    if (peer.finishSync && reporter.finishSync) send(seat.socket, "room:finish:1");
  }
}

function leave(room, seat, reason, closeCode) {
  if (!room.seats.has(seat)) return;
  const heartbeat = [...room.seats].map(({ rttMs, peakRttMs }) => ({ rttMs, peakRttMs }));
  const input = [...room.seats].map(player => player.input);
  const route = room.route;
  const turnPort = room.turnPort ?? room.pool.turnPort;
  clearInterval(seat.ping);
  clearTimeout(seat.hide);
  clearTimeout(seat.expire);
  room.seats.delete(seat);
  resetRoomRoute(room);
  const remaining = room.seats.values().next().value;
  if (remaining?.socket) {
    remaining.resumeToken = undefined;
    renewHeartbeat(room, remaining);
    send(remaining.socket, "2");
  } else {
    clearTimeout(remaining?.expire);
    room.seats.clear();
    room.pool.rooms.delete(room.id);
  }
  if (remaining && !remaining.socket) room.watch.remove(remaining, false);
  room.watch.remove(seat, reason === "spectate");
  seat.socket?.close(1000);
  console.log(JSON.stringify({ event: "netplay_departure", archiveVersionId: room.pool.id, roomId: room.id,
    route: turnPort ? "hong_kong_turn_udp" : route, turnPort, reason, closeCode,
    remaining: remaining?.socket ? room.seats.size : 0, forwarded: room.forwarded, heartbeat, input }));
  publishDirectory(room.pool);
}

function renewHeartbeat(room, seat) {
  clearTimeout(seat.hide);
  clearTimeout(seat.expire);
  seat.lastPong = Date.now();
  if (room.route !== "webrtc") seat.hide = setTimeout(() => publishDirectory(room.pool), heartbeatHideMs);
  seat.expire = setTimeout(() => {
    const socket = seat.socket;
    if (!canResumeControl(room)) leave(room, seat, "heartbeat_timeout");
    socket?.terminate();
  }, heartbeatTimeoutMs);
}

function assistInputs(room, receiver, retry = false) {
  const active = room.activeSelection;
  const start = retry || !active.extraTurn;
  active.extraTurn = true;
  const now = Date.now();
  for (const [index, peer] of [...room.seats].entries()) {
    if (!receiver || peer === receiver) peer.requestedInputPath = true;
    if (!start && peer === receiver) continue;
    // Keep the existing wire ID. A new association can allocate on either
    // port, even when 443 is filtered or the original NAT mapping is gone.
    sendRoute(peer, {
      type: "input-assist", round: active.round, path: "turn443", split: peer !== receiver,
      attempt: active.attempt, iceServers: start ? [
        ...turnIceServers(room.id, index, 443, now),
        ...turnIceServers(room.id, index, 3478, now),
      ] : undefined,
    });
  }
  console.log(JSON.stringify({ event: "netplay_input_assist", archiveVersionId: room.pool.id,
    roomId: room.id, round: active.round, receiver: receiver?.seatNumber, start,
    reason: retry ? "assist_retry" : receiver ? "input_gaps" : "backup_closed", ports: [443, 3478] }));
}

function receiveText(room, seat, data) {
  if (data.startsWith("watch:")) {
    room.watch.command(seat, data, () => leave(room, seat, "spectate"));
    return;
  }
  if (data.startsWith("room:finish:")) {
    const peers = [...room.seats];
    if (peers.every(peer => peer.finishSync)) room.finish.receive(seat, peers, data);
    return;
  }
  if (seat.recording && data.startsWith("room:record:")) {
    const peers = [...room.seats];
    const ruleset = peers.find(peer => peer.account?.ruleset)?.account.ruleset
      ?? (room.pool.id === gyokuroV12Path ? "1.2.0" : undefined);
    const details = {
      ...(ruleset ? { ruleset } : {}),
      roomId: room.id, netplaySpaceId: seat.account?.spaceId, route: room.activeSelection?.path ?? room.route,
      backup: room.activeSelection?.backup,
    };
    if (seat.recording === 2) {
      if (data.startsWith("room:record:open:")) {
        const grant = room.record.grant(Number(data.slice(17)), seat, peers, details, identityKey);
        if (grant) send(seat.socket, grant);
      }
      return;
    }
    room.record.receive(data, seat, peers, details, async batch => {
      const body = JSON.stringify(batch);
      const signature = createHmac("sha256", identityKey).update("netplay-recording/v1\n").update(body).digest("hex");
      const response = await fetch(new URL("/api/netplay-recordings/ingest", origin), {
        method: "POST", body, signal: AbortSignal.timeout(8000),
        headers: { "Content-Type": "application/json", "X-Netplay-Recording": signature },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    }, message => send(seat.socket, message));
    return;
  }
  if (data.startsWith("room:password:")) {
    if ([...room.seats][0] !== seat) return;
    const password = parseRoomPassword(data.slice(14));
    if (!password) return;
    if (password.enabled && !room.password.enabled) room.watch.lock();
    room.password = password;
    sendRoomSettings(room);
    publishDirectory(room.pool);
    return;
  }
  if (seat.diagnostics && /^room:leaving:(local_leave|room_replaced|transport_ended):\d{1,15}$/.test(data)) {
    console.log(JSON.stringify({ event: "netplay_client_close", archiveVersionId: room.pool.id, roomId: room.id,
      seat: seat.seatNumber, round: room.selection?.round ?? room.negotiation?.startedAt,
      path: room.activeSelection?.path, reason: data.split(":")[2], reportedRound: Number(data.split(":")[3]), serverAtMs: Date.now() }));
    return;
  }
  if (seat.diagnostics && data.startsWith("room:diagnostic:")) {
    const diagnostic = parseNetplayDiagnostic(data);
    const turnPort = room.turnPort ?? room.pool.turnPort;
    const flow = seat.relayInput?.match === diagnostic?.match ? seat.relayInput : undefined;
    const selection = flow?.selection ?? room.activeSelection;
    if (diagnostic) console.log(JSON.stringify({
      ...diagnostic, event: "netplay_stall", archiveVersionId: room.pool.id, roomId: room.id,
      seat: seat.seatNumber, platform: seat.platform,
      route: flow && !selection?.directRescue ? "hong_kong_websocket" : turnPort ? "hong_kong_turn_udp" : room.route,
      path: selection?.path, backup: selection?.backup,
      inputAssist: selection?.inputAssist, extraTurn: selection?.extraTurn,
      ...(flow && { relayIngressMaxGapMs: flow.peak, relayIngressGaps100: flow.gaps,
        relayForwardPeakBytes: flow.buffered }),
      inputProtocol: room.route === "webrtc" || selection?.backup || selection?.inputAssist ? room.inputProtocol ?? 0 : 0,
    }));
    return;
  }
  if (data === "room:pong") {
    if (!canResumeControl(room) && Date.now() - seat.lastPong >= heartbeatTimeoutMs) {
      leave(room, seat, "heartbeat_timeout");
      return;
    }
    if (seat.pingAt) {
      seat.rttMs = Math.round(performance.now() - seat.pingAt);
      seat.peakRttMs = Math.max(seat.peakRttMs ?? 0, seat.rttMs);
      seat.pingAt = 0;
    }
    const hidden = isStale(room);
    renewHeartbeat(room, seat);
    if (hidden) publishDirectory(room.pool);
    return;
  }
  if (seat.inputStats && room.seats.size === 2) {
    const input = /^room:input:(\d{1,9}):(\d{1,9}):(?:\d{1,9}:)?(-1|\d{1,9})$/.exec(data);
    if (input) {
      const [received, peakReceiveGapMs, peerRttMs] = input.slice(1).map(Number);
      seat.input = { received, peakReceiveGapMs, peerRttMs };
      return;
    }
  }

  if ((room.selection || room.recheck) && data.startsWith("route:")) {
    if (Buffer.byteLength(data) > 49_152) return;
    let message;
    try {
      message = JSON.parse(data.slice(6));
    } catch {
      return;
    }
    if (room.recheck && message?.round === room.recheck.round) {
      if (room.recheck.choice && message.type === "failed" && message.path === "direct") cancelRecheck(room);
      else if (Buffer.byteLength(data) <= 24_576) room.recheck.receive(seat, message);
      return;
    }
    if (!room.selection) return;
    const active = room.activeSelection;
    const extraTurn = active?.extraTurn && message?.path === "turn443";
    if (active?.inputAssist && message?.round === active.round && message.path === "turn443") {
      if (message.type === "input-gaps" && !seat.requestedInputPath) {
        assistInputs(room, seat);
        return;
      }
      if (extraTurn && message.attempt !== active.attempt) return;
      if (extraTurn && message.type === "failed" && !active.retryPending &&
          (active.attempt ?? 0) < 2 && [...room.seats].every(peer => peer.routeRecovery)) {
        active.retryPending = true;
        setTimeout(() => {
          if (room.activeSelection !== active || room.seats.size !== 2) return;
          active.retryPending = false;
          active.attempt = (active.attempt ?? 0) + 1;
          assistInputs(room, undefined, true);
        }, active.attempt ? 3000 : 750).unref();
      }
      if (extraTurn && message.type === "signal" && message.value && typeof message.value === "object" &&
          Buffer.byteLength(data) <= 24_576) {
        sendRoute([...room.seats].find(peer => peer !== seat), message);
        return;
      }
    }
    if (message?.type === "ice-stats" && seat.diagnostics && message.round === room.selection.round &&
        (message.path === "direct" || message.path === "turn" || extraTurn)) {
      const snapshot = parseIceStats(message.snapshot);
      if (!snapshot || snapshot.negotiationStartedAt !== message.round) return;
      const phases = seat.routeIceStats ??= new Set();
      const key = message.path + ":" + snapshot.phase + (snapshot.phase === "state" ? ":" + snapshot.stateIndex : "");
      if (phases.has(key)) return;
      phases.add(key);
      console.log(JSON.stringify({ ...snapshot, event: "netplay_ice_stats", archiveVersionId: room.pool.id,
        roomId: room.id, seat: seat.seatNumber, platform: seat.platform,
        round: message.round, path: message.path, route: room.route, serverAtMs: Date.now() }));
      return;
    }
    if (message?.type === "failed" && message.round === room.selection.round &&
        (message.path === "direct" || message.path === "turn" || extraTurn) &&
        typeof message.reason === "string" && /^[a-z_]{1,40}$/.test(message.reason)) {
      console.log(JSON.stringify({ event: "netplay_ice_failure", archiveVersionId: room.pool.id,
        roomId: room.id, seat: seat.seatNumber, platform: seat.platform,
        round: message.round, path: message.path, reason: message.reason,
        connectionId: typeof message.connectionId === "string" && /^[0-9a-f]{32}$/.test(message.connectionId) ? message.connectionId : undefined,
        serverAtMs: Date.now() }));
    }
    if (room.route === "pending" && Buffer.byteLength(data) <= 24_576) room.selection.receive(seat, message);
    else if (active && message?.round === active.round &&
      (message.path === active.path || active.backup && message.path === active.backup ||
       active.inputAssist === "direct" && message.path === "direct" || extraTurn)) {
      if (message.type === "failed") {
        if (message.path === active.path) rtcFailed(room, seat);
        else if (message.path === "direct") active.inputAssist = "standby";
        else if (message.path === active.backup) {
          seat.backupClosed = true;
          if (active.inputAssist && !active.extraTurn) assistInputs(room);
          console.log(JSON.stringify({ event: "netplay_backup_closed", archiveVersionId: room.pool.id, roomId: room.id,
            seat: seat.seatNumber, path: active.backup, turnPort: 3478 }));
        }
      }
      else if (message.type === "ice-pair") {
        const pair = /^(host|srflx|prflx|relay):(host|srflx|prflx|relay):(udp|tcp)$/.exec(message.value);
        if (pair) {
          const [, localCandidateType, remoteCandidateType, protocol] = pair;
          console.log(JSON.stringify({ event: "netplay_ice_pair", archiveVersionId: room.pool.id, roomId: room.id,
            seat: [...room.seats].indexOf(seat) + 1, path: message.path, localCandidateType, remoteCandidateType, protocol }));
        }
      }
    }
    return;
  }

  const rtc = room.negotiation;
  if (!rtc) return;
  if (data.startsWith("rtc:ice-stats:")) {
    const snapshot = parseIceStats(data.slice("rtc:ice-stats:".length));
    if (!snapshot || snapshot.negotiationStartedAt !== rtc.startedAt) return;
    if (snapshot.phase === "connected" && room.route !== "webrtc") return;
    if (snapshot.phase === "fallback" && room.route !== "hong_kong_websocket") return;
    const phases = seat.routeIceStats ??= new Set();
    const key = snapshot.phase + (snapshot.phase === "state" ? ":" + snapshot.stateIndex : "");
    if (phases.has(key)) return;
    phases.add(key);
    const selected = snapshot.pairs.find(pair => pair.selected);
    const local = selected && snapshot.candidates.find(candidate => candidate.number === selected.local && candidate.side === "local");
    const remote = selected && snapshot.candidates.find(candidate => candidate.number === selected.remote && candidate.side === "remote");
    console.log(JSON.stringify({ ...snapshot, event: "netplay_ice_stats", archiveVersionId: room.pool.id, roomId: room.id,
      seat: seat.seatNumber, platform: seat.platform, turnPort: room.pool.turnPort,
      localCandidateType: local?.type, remoteCandidateType: remote?.type, relayProtocol: local?.relayProtocol,
      round: rtc.startedAt, route: room.route, serverAtMs: Date.now() }));
    return;
  }
  const prefix = "rtc:round:" + rtc.startedAt + ":";
  if (!data.startsWith(prefix)) return;
  const message = data.slice(prefix.length);
  if (message === "fail") {
    if (room.route === "pending") selectRoute(room, "hong_kong_websocket", "client_failure");
    else if (room.route === "webrtc") rtcFailed(room, seat);
    return;
  }
  const icePair = /^ice-pair:webrtc:(host|srflx|prflx|relay):(host|srflx|prflx|relay):(udp|tcp)$/.exec(message);
  if (room.route === "webrtc" && icePair) {
    const [, localCandidateType, remoteCandidateType, protocol] = icePair;
    console.log(JSON.stringify({ event: "netplay_ice_pair", archiveVersionId: room.pool.id, roomId: room.id,
      seat: [...room.seats].indexOf(seat) + 1, localCandidateType, remoteCandidateType, protocol }));
    return;
  }
  if (room.route !== "pending") return;
  if (message === "ready") {
    rtc.ready.add(seat);
    if (rtc.ready.size === 2) selectRoute(room, "webrtc", "connected");
  } else if (message.startsWith("signal:") && Buffer.byteLength(message) <= 24_576) {
    seat.signals++;
    const other = [...room.seats].find(player => player !== seat);
    send(other?.socket, "rtc:" + message);
  } else if (/^diag:[a-z_]{1,48}$/.test(message) && seat.milestones.length < 32) {
    const milestone = message.slice(5);
    if (!seat.milestones.includes(milestone)) seat.milestones.push(milestone);
  }
}

function attachRoomSocket(socket, room, seat) {
  seat.socket = socket;
  seat.pingAt = 0;
  if (seat.diagnostics) send(socket, "room:diagnostics:1");
  if (seat.recording) send(socket, `room:record:${seat.recording}`);
  renewHeartbeat(room, seat);
  seat.ping = setInterval(() => {
    // A new ping on a resumable route also tells the client its previous pong arrived.
    if (canResumeControl(room) && seat.pingAt) return;
    seat.pingAt = performance.now();
    send(socket, seat.inputStats ? "room:ping:stats" : "room:ping");
  }, heartbeatIntervalMs);

  socket.on("close", code => {
    if (!room.seats.has(seat) || seat.socket !== socket) return;
    cancelRecheck(room);
    if (!canResumeControl(room) || code === 1000 || code === 1001) {
      leave(room, seat, "socket_close", code);
      return;
    }
    clearInterval(seat.ping);
    clearTimeout(seat.hide);
    clearTimeout(seat.expire);
    seat.socket = undefined;
    seat.expire = setTimeout(() => leave(room, seat, "control_resume_timeout", code), heartbeatTimeoutMs);
    console.log(JSON.stringify({ event: "netplay_control_disconnected", archiveVersionId: room.pool.id, roomId: room.id,
      seat: [...room.seats].indexOf(seat) + 1, closeCode: code }));
  });

  socket.on("message", (data, binary) => {
    if (!room.seats.has(seat) || seat.socket !== socket) return;
    if (!binary) {
      const text = data.toString();
      if (!updateToyIdentity(text, room.pool, seat.identity, seat.account)) receiveText(room, seat, text);
      return;
    }
    const other = [...room.seats].find(player => player !== seat);
    if (room.recheck?.acceptsSocketProbe(data) || (room.route === "pending" && room.selection?.acceptsSocketProbe(data))) {
      send(other?.socket, data);
      return;
    }
    const rescue = room.activeSelection?.directRescue;
    const mirroredInput = (rescue || room.activeSelection?.backup || room.activeSelection?.inputAssist) && data.length >= 16 && data.length <= 272 &&
      data.readUInt32LE(0) === 0x31504e49 && data.readInt32LE(4) > 0;
    if (room.seats.size !== 2 || (room.route === "hong_kong_websocket"
      ? !([4, 8, 12].includes(data.length) || mirroredInput)
      : !(rescue && mirroredInput))) return;
    if (data.length === 12 && data.readInt32LE(4) === -1) {
      (room.ready ??= new Map()).set(seat, data);
      forwardMatchReady(room);
      return;
    }
    if (other?.socket?.readyState === WebSocket.OPEN) {
      // Count only advancing INP1 histories. ACKs and retries would otherwise
      // make a stalled direction look healthy. Never log the input masks.
      if (mirroredInput && data.length > 16 && seat.diagnostics) {
        const match = data.readInt32LE(4), through = data.readInt32LE(12) + data.length - 17;
        const now = performance.now();
        if (seat.relayInput?.match !== match)
          seat.relayInput = { match, selection: room.activeSelection, through: 0, last: now, gaps: 0, peak: 0, buffered: 0 };
        const flow = seat.relayInput;
        if (through > flow.through) {
          const gap = Math.round(now - flow.last);
          if (gap >= 100) ++flow.gaps;
          flow.peak = Math.max(flow.peak, gap);
          flow.buffered = Math.max(flow.buffered, other.socket.bufferedAmount);
          flow.last = now;
          flow.through = through;
        }
      }
      send(other.socket, data);
      room.forwarded++;
    }
  });
}

function joinRoom(socket, { roomId, pool, identity, account, rtc, inputStats, inputProtocol, platform, routeSelection, routeRecheck, routeInputMirror, routeInputAssist, routeRecovery, diagnostics, routeIceDiagnostics, roomAccess, recording, finishSync, member }) {
  const room = pool.rooms.get(roomId) ?? { id: roomId, pool, seats: new Set(), forwarded: 0,
    password: createRoomPassword(), record: createMatchRecording(), finish: createMatchFinish((peer, text) => send(peer.socket, text), (match, phase, decision) => {
      if (phase === "start") room.watch.start(match);
      else room.watch.finish(match, decision);
      if (phase !== "abort") recheckDirect(room, match, phase);
    }) };
  room.watch ??= new SpectatorRoom(room, refreshAudience, profileByPath.get(pool.id));
  const seat = { identity, account, member, rtc, routeSelection, routeRecheck, routeInputMirror, routeInputAssist, routeRecovery, inputStats, inputProtocol, platform, diagnostics, routeIceDiagnostics, roomAccess, recording, finishSync,
    seatNumber: room.seats.size + 1, rttMs: null, peakRttMs: null, signals: 0, milestones: [] };
  room.seats.add(seat);
  pool.rooms.set(roomId, room);
  attachRoomSocket(socket, room, seat);
  sendRoomSettings(room);
  room.watch.add(seat);
  if (room.seats.size === 1) {
    send(socket, "2");
  } else {
    room.forwarded = 0;
    for (const [index, player] of [...room.seats].entries()) {
      player.seatNumber = index + 1;
      player.rttMs = player.peakRttMs = null;
      player.input = undefined;
      player.relayInput = undefined;
      player.backupClosed = false;
      player.requestedInputPath = false;
      player.routeIceStats = undefined;
      player.signals = 0;
      player.milestones = [];
    }
    const seats = [...room.seats];
    if (seats.every(peer => peer.finishSync)) for (const peer of seats) send(peer.socket, "room:finish:1");
    room.inputProtocol = seats.every(player => player.inputProtocol === 1) ? 1 : 0;
    if (pool.mode === "auto" && seats.every(player => player.routeSelection)) {
      room.route = "pending";
      const round = room.lastRound = Math.max(Date.now(), (room.lastRound ?? 0) + 1);
      const inputMirror = Boolean(turnKey && room.inputProtocol === 1 && seats.every(player => player.rtc && player.routeInputMirror));
      const turnPort = inputMirror ? 3478 : 443;
      const paths = ["websocket"];
      if (seats.every(player => player.rtc)) {
        paths.push("direct");
        if (turnKey) paths.push("turn");
      }
      room.selection = startRouteSelection({
        round, seats, paths, send: sendRoute, inputMirror, inputProtocol: room.inputProtocol,
        report(details) {
          console.log(JSON.stringify({ event: "netplay_route_probe", archiveVersionId: pool.id, roomId, round, ...details }));
        },
        commit(path, measurements, backup) {
          let inputAssist;
          if (inputMirror && path === "websocket" && seats.every(player => player.routeInputAssist)) {
            const direct = measurements.find(candidate => candidate.path === "direct");
            inputAssist = direct && !direct.failed && direct.ready.every(Boolean) ? "direct" : "standby";
          }
          selectRoute(room, path === "websocket" ? "hong_kong_websocket" : "webrtc",
            "measured", { round, path, backup, inputAssist, measurements, turnPort: path === "turn" ? turnPort : undefined,
              backupTurnPort: backup ? turnPort : undefined });
        },
        fail(measurements) {
          console.log(JSON.stringify({ event: "netplay_route", archiveVersionId: pool.id, roomId, round,
            reason: "no_usable_route", negotiationMs: Date.now() - round, measurements,
            iceDiagnostics: seats.map(seat => seat.diagnostics && seat.routeIceDiagnostics) }));
          sendRoute(seats[1], { type: "rejected", round, reason: "transport" });
          leave(room, seats[1], "route_unavailable");
        },
      });
      for (const [index, player] of seats.entries()) {
        sendRoute(player, {
          type: "start", round, offer: index === 0, inputProtocol: room.inputProtocol,
          diagnostics: player.diagnostics && player.routeIceDiagnostics,
          paths: paths.map(path => path === "websocket" ? { id: path } : {
            id: path, relayOnly: path === "turn",
            iceServers: path === "turn" ? turnIceServers(roomId, index, turnPort, round) : iceServers,
          }),
        });
      }
    } else if (pool.mode !== "relay" && pool.mode !== "auto" && seats.every(player => player.rtc)) {
      room.route = "pending";
      const startedAt = room.lastRound = Math.max(Date.now(), (room.lastRound ?? 0) + 1);
      room.negotiation = { startedAt, ready: new Set(),
        timer: setTimeout(() => selectRoute(room, "hong_kong_websocket", "timeout"), 8_000) };
      for (const [index, player] of seats.entries()) {
        const relayOnly = Boolean(pool.turnPort);
        const servers = relayOnly ? turnIceServers(roomId, index, pool.turnPort, startedAt) : iceServers;
        send(player.socket, "rtc:start:" + JSON.stringify({ iceServers: servers, offer: index === 0,
          negotiationStartedAt: startedAt, scoped: true, relayOnly, inputProtocol: room.inputProtocol,
          ...(relayOnly && { compareRelay: false }) }));
      }
    } else {
      selectRoute(room, "hong_kong_websocket", pool.mode === "relay" ? "forced_relay" : "rtc_unavailable");
    }
  }
  publishDirectory(pool);
}

function json(response, body, corsOrigin = origin) {
  response.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": corsOrigin,
    Vary: "Origin",
  });
  response.end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  const fromToy = request.headers.origin === toyOrigin && toySpaces.size > 0;
  if (request.method === "GET" && request.url === "/healthz") {
    let activeRooms = 0, activePartyConnections = 0;
    const party = {pools: partyPaths.size, rooms: 0, domains: 0, matches: partyBudget.matches,
      viewers: partyBudget.viewers, seats: 0, channels: {map: 0, table: 0, realm: 0},
      reserved: partyBudget.reserved, records: partyBudget.bytes,
      ...partyBudget.metrics, month: usage.month, estimatedBytes: usage.bytes, monthLimit,
      admissionPaused: partyBudget.admissionPaused};
    for (const pools of spaces.values()) {
      for (const pool of Object.values(pools)) {
        activeRooms += pool.rooms.size;
        const service = pool.parties;
        if (!service) continue;
        party.rooms += service.rooms.size;
        party.domains += service.domains.rooms.size;
        for (const room of service.rooms.values()) party.seats += room.players.length;
        for (const c of service.connections) if (c.member?.scope) party.channels[c.member.scope]++;
        // A viewer can still be reading a replay after the last player left.
        activePartyConnections += service.connections.size;
      }
    }
    activeRooms += party.rooms + party.domains;
    json(response, { ok: true, route: "hong_kong_websocket", direct: true, turnUdp: Boolean(turnKey), roomPassword: true,
      archiveVersionId: spacePathId, spacePathIds, profileIdentity: Boolean(identityKey),
      dynamicSpaces: Boolean(identityKey), activeRooms, activePartyConnections, party });
  } else if (request.headers.origin && request.headers.origin !== origin && !fromToy) {
    response.writeHead(403).end();
  } else if (request.method === "GET" && (request.url === defaultAvatar ||
      /^\/api\/(?:media\/blobs|toy\/gyokuro-netplay\/portrait)\/[a-f0-9]{64}$/.test(request.url) &&
      [...(fromToy ? toySpaces : spaces).values()].some(pools => Object.values(pools).some(({ directory, rooms }) =>
        [...directory.values()].some(identity => identity.avatar === request.url) ||
        [...rooms.values()].some(({ seats }) => [...seats].some(({ identity }) => identity.avatar === request.url)))))) {
    const upstream = await fetch(origin + request.url, { signal: AbortSignal.timeout(8_000) }).catch(() => null);
    const contentType = upstream?.headers.get("Content-Type");
    if (!upstream?.ok || !upstream.body || !contentType?.startsWith("image/")) {
      await upstream?.body?.cancel().catch(() => {});
      response.writeHead(upstream?.status === 404 ? 404 : 502).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": request.url.startsWith("/api/toy/") ? "no-store" : "public, max-age=300",
      "Access-Control-Allow-Origin": fromToy ? toyOrigin : origin,
      Vary: "Origin",
      "X-Content-Type-Options": "nosniff",
    });
    await pipeline(Readable.fromWeb(upstream.body), response).catch(() => {});
  } else if (request.method === "GET") {
    const target = route(request);
    if (target?.party) {
      response.writeHead(404).end();
      return;
    }
    if (fromToy && (!target?.account || !toySpaces.has(target.pool.id))) {
      response.writeHead(403).end();
      return;
    }
    if (request.url === "/online" && !fromToy) {
      const counts = {};
      for (const [id, modes] of spaces) {
        for (const [mode, pool] of Object.entries(modes)) {
          const suffix = mode === "relay" ? "" : mode + "/";
          counts["/api/netplay/v1/" + id + "/" + suffix] = pool.directory.size;
        }
      }
      json(response, counts);
      return;
    }
    if (target?.directory) {
      json(response, listRooms(target.pool), fromToy ? toyOrigin : origin);
      return;
    }
    response.writeHead(404).end();
  } else {
    response.writeHead(404).end();
  }
});

function joinError(target, code) {
  const room = target.pool.rooms.get(target.roomId);
  if (target.mode === "join" && (!room || isStale(room))) return "closed";
  if (room && (room.seats.size === 2 || target.mode === "create" || isStale(room))) return "full";
  if (room?.password.enabled && code !== room.password.code && !room.watch.viewers.has(target.member))
    return code === null ? "password_required" : "password_incorrect";
}

server.on("upgrade", (request, socket, head) => {
  const target = route(request);
  const originAllowed = request.headers.origin === origin ||
    (request.headers.origin === toyOrigin && target?.account && toySpaces.has(target.pool.id));
  // Authenticate the existing numeric path first, before consulting either
  // room pool. A party and a duel can safely share the same public number.
  if (originAllowed && target?.party) {
    // Legacy unsigned duel URLs never qualify for a signed party space.
    // The roomAccess flag selects the handshake, it is not a credential.
    if (!target.roomAccess || (identityKey && !target.account)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    if (target.directory) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    partyWss.handleUpgrade(request, socket, head, client => {
      client.on("error", () => client.terminate());
      if (!target.pool.parties) {
        if (partyPaths.size >= 16 || partyBudget.admissionPaused) {
          partyBudget.metrics.rejected++;
          client.send(JSON.stringify({op: "error", error: 10, fatal: 1}));
          client.close(1000);
          return;
        }
        const space = target.pool.id;
        target.pool.parties = new PartyPool({
          budget: partyBudget,
          report(reason, room, peer, closeCode) {
            const round = peer?.role ? peer.record : room.current;
            console.log(JSON.stringify({event: "netplay_party_connection", space, room: room.id,
              match: round.id, phase: round.phase, reason, closeCode, through: round.through,
              ...(peer && {seat: peer.seat, role: peer.role, cursor: peer.role ? peer.cursor : round.next[peer.seat - 1]})}));
          },
        });
        partyPaths.add(target.pool);
      }
      const source = target.account?.toy ? "toy" : "site";
      target.pool.parties.connect(target.roomId, client, source + "/" + (target.account?.userId ?? 0));
    });
    return;
  }
  const room = target?.pool.rooms.get(target.roomId);
  const resume = target?.resume && canResumeControl(room) &&
    [...room.seats].find(seat => seat.resumeToken === target.resume &&
      (!seat.socket || Date.now() - seat.lastPong >= heartbeatHideMs));
  const error = target && !target.directory && !target.roomAccess && !target.resume ? joinError(target, null) : undefined;
  const status = !originAllowed ? 403
    : !target ? 404
    : target.resume ? (resume ? 0 : 404)
    : error === "closed" ? 404 : error === "full" ? 409 : error ? 403 : 0;
  if (status) {
    if (target?.pool.mode === "auto" && target.routeSelection && target.mode === "join" && (status === 404 || status === 409)) {
      rtcWss.handleUpgrade(request, socket, head, client => {
        client.on("error", () => client.terminate());
        sendRoute({ socket: client }, { type: "rejected", reason: status === 409 ? "full" : "closed" });
        client.close(1000);
      });
      return;
    }
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    return;
  }
  const handler = target.pool.mode === "relay" && !target.diagnostics && !target.account?.toy && !target.spectate ? wss : rtcWss;
  handler.handleUpgrade(request, socket, head, client => {
    client.on("error", () => client.terminate());
    if (target.directory) watchDirectory(client, target);
    else if (resume) {
      cancelRecheck(room);
      const previous = resume.socket;
      clearInterval(resume.ping);
      attachRoomSocket(client, room, resume);
      if (resume.member) send(client, "watch:" + JSON.stringify(room.watch.state(resume)));
      previous?.terminate();
      sendRoomSettings(room);
      if (resume.routeRecheck) sendRoute(resume, { type: "resumed", ...room.activeSelection });
      send(client, String(3 + [...room.seats].indexOf(resume)));
      room.finish.restore(resume);
      forwardMatchReady(room);
      console.log(JSON.stringify({ event: "netplay_control_resumed", archiveVersionId: room.pool.id, roomId: room.id,
        seat: [...room.seats].indexOf(resume) + 1 }));
    } else if (target.roomAccess) {
      const timer = setTimeout(() => client.close(1008), 5_000);
      client.once("close", () => clearTimeout(timer));
      client.once("message", (data, binary) => {
        clearTimeout(timer);
        const entry = !binary && parseJoinPassword(data.toString());
        if (!entry) return client.close(1008);
        target.member = seatMember(target, entry.watch);
        const error = joinError(target, entry.code);
        if (error) {
          send(client, "room:rejected:" + error);
          client.close(1000);
          return;
        }
        joinRoom(client, target);
      });
    } else joinRoom(client, target);
  });
});

server.listen(port, "127.0.0.1");
