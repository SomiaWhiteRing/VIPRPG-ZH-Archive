// The original selection screen and the old round anchor use these
// bounds. Keep them out of room transport and generic recording code.
export function validArena(start) {
  return [1, 6, 7, 8, 9, 11, 12, 13, 14, 15, 19].includes(start.map) &&
    start.fighters?.length === 2 && start.fighters.every(n => Number.isInteger(n) && n >= 1 && n <= 19 && n !== 16) &&
    [1, 2, 3].includes(start.rounds);
}

export function project(start) {
  if (validArena(start)) return {fighters: start.fighters, rounds: start.rounds};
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
