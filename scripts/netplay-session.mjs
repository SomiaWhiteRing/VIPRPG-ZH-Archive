// No evaluation of game code at the relay. Only the envelope is shared.
function decode(text, limit) {
  if (typeof text !== "string" || text.length > limit) return;
  try { return JSON.parse(text); } catch { return; }
}

export function validSession(text) {
  const data = decode(text, 4096);
  return data?.version === 2 && typeof data.game === "string" && /^[a-z0-9_.-]{1,64}$/.test(data.game)
    && data.initialState !== undefined;
}

export function readOutcome(text) {
  const value = decode(text, 512);
  if (value?.version === 2 && [0, 1, 2].includes(value.winner)) return value;
}

export function readSession(start) {
  if (!start || !Number.isSafeInteger(start.seed) || start.seed < -2147483648 || start.seed > 2147483647 ||
      !Number.isInteger(start.map) || start.map < 1 || start.map > 9999) return;
  if (start.session !== undefined && !validSession(start.session)) return;
  const {seed, map, session} = start;
  const legacy = legacyDuel(start);
  if (!legacy && (!session || start.fighters !== undefined || start.rounds !== undefined)) return;
  return {seed, map, ...legacy, session};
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

export function winningSeat(decision) {
  const outcome = readOutcome(decision.outcome);
  return outcome ? outcome.winner : decision.first === decision.second ? 0 : decision.first > decision.second ? 1 : 2;
}

// Original directory clients require these keys before their first "setup"
// command, including when routed through a built-in space.
export const legacyRoom = {
  defaults: {stage: 0, format: 2},
  setup({stage, format}) {
    if (Number.isInteger(stage) && stage >= 0 && stage <= 11 &&
        Number.isInteger(format) && format >= 1 && format <= 6) return {stage, format};
  },
};
