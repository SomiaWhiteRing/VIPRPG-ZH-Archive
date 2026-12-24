import { adapters, legacyRoom } from "./netplay-adapters.mjs";

export { legacyRoom };
const utf8 = new TextEncoder();
// No evaluation of game code at the relay. Only the envelope is shared.
function decode(text, limit) {
  if (typeof text !== "string" || text.length > limit || utf8.encode(text).length > limit) return;
  try { return JSON.parse(text); } catch { return; }
}

function parseSession(text) {
  const data = decode(text, 4096);
  if (data?.version === 2 && typeof data.game === "string" && /^[a-z0-9_.-]{1,64}$/.test(data.game)
    && data.initialState !== undefined) return data;
}

export function readOutcome(text) {
  const value = decode(text, 512);
  if (value?.version === 2 && [0, 1, 2].includes(value.winner) && value.result !== undefined) return value;
}

export function readSession(start, expectedGame) {
  if (!start || !Number.isSafeInteger(start.seed) || start.seed < -2147483648 || start.seed > 2147483647 ||
      !Number.isInteger(start.map) || start.map < 1 || start.map > 9999) return;
  const packet = start.session === undefined ? undefined : parseSession(start.session);
  if (start.session !== undefined && !packet) return;
  if (expectedGame && packet && packet.game !== expectedGame) return;
  const {seed, map, session} = start;
  const legacy = legacyDuel(start);
  if (!legacy && (!session || start.fighters !== undefined || start.rounds !== undefined)) return;
  const adapter = adapters.get(packet?.game ?? expectedGame);
  if (adapter && (!legacy || !adapter.valid(start))) return;
  if (legacy && packet) {
    if (!adapter || JSON.stringify(adapter.project(start)) !== JSON.stringify(packet.initialState)) return;
  }
  return {seed, map, ...legacy, session};
}

// Unconfigured legacy deployments retain their setup controls. A named
// profile restricts only its own space. A pure v2 title needs no adapter.
export function roomProfile(game) {
  if (!game) return legacyRoom;
  if (!/^[a-z0-9_.-]{1,64}$/.test(game)) throw new Error("Invalid netplay profile");
  const adapter = adapters.get(game);
  return {
    setup: adapter?.setup, defaults: adapter?.defaults,
    readArena(start, match) {
      if (start?.seed !== match || (!adapter && !start.session)) return;
      return readSession(start, game);
    },
  };
}

// Both projections must agree. Older clients only send the legacy one.
export function mergeHeaders(a, b) {
  const {session: x, ...first} = a;
  const {session: y, ...second} = b;
  if (JSON.stringify(first) !== JSON.stringify(second) || (x && y && x !== y)) return;
  return {...first, session: x ?? y};
}

function legacyDuel(start) {
  if (!Array.isArray(start.fighters) || start.fighters.length !== 2 ||
      !start.fighters.every(n => Number.isInteger(n) && n >= 0 && n <= 9999999) ||
      !Number.isInteger(start.rounds) || start.rounds < 1 || start.rounds > 255) return;
  return {fighters: start.fighters, rounds: start.rounds};
}

// V1 has two scores. A custom result is allowed only when both seats
// explicitly opted out of that projection.
export function validResult(text, first, second, custom) {
  if (text === undefined) return !custom;
  const value = readOutcome(text);
  if (!value) return false;
  if (custom) return first === 0 && second === 0;
  return value.winner === scoreWinner(first, second) && Array.isArray(value.result) &&
    value.result.length === 2 && value.result[0] === first && value.result[1] === second;
}

function scoreWinner(first, second) {
  return first === second ? 0 : first > second ? 1 : 2;
}

export function winningSeat(decision) {
  const outcome = readOutcome(decision.outcome);
  return outcome ? outcome.winner : scoreWinner(decision.first, decision.second);
}
