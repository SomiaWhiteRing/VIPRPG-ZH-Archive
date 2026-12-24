import { legacyRoom, validSession } from "./netplay-session.mjs";

export const gyokuro = {
  readArena: readGyokuroArena,
  ...legacyRoom,
};

function readGyokuroArena(start, match) {
  if (!start || start.seed !== match || !Number.isInteger(start.map) ||
      ![1, 6, 7, 8, 9, 11, 12, 13, 14, 15, 19].includes(start.map) ||
      !Array.isArray(start.fighters) || start.fighters.length !== 2 ||
      !start.fighters.every(n => Number.isInteger(n) && n >= 1 && n <= 19 && n !== 16) ||
      ![1, 2, 3].includes(start.rounds)) return;
  if (start.session !== undefined && !validSession(start.session)) return;
  return {session: start.session, seed: match, map: start.map, fighters: start.fighters, rounds: start.rounds};
}
