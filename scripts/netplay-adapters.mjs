import { validArena, project as fighters, legacyRoom } from "./netplay-gyokuro.mjs";

function validBattle(start) {
  return [163, 111, 105, 112, 104, 107, 109, 110].includes(start.map) && start.rounds === 1 &&
    start.fighters?.length === 2 && start.fighters.every(n => Number.isInteger(n) && n >= 1 && n <= 1100000);
}

function kits(start) {
  if (!validBattle(start)) return;
  return start.fighters.map(n => ({
    tank: Math.floor((n - 1) / 100000),
    plan: String((n - 1) % 100000).padStart(5, "0").split("").map(Number),
  }));
}

// Only titles with an existing positional wire format need a converter.
// The relay never loads code from a game package.
export const adapters = new Map([
  ["gyokuro", {project: fighters, valid: validArena, ...legacyRoom}],
  ["iron-busters", {project: kits, valid: validBattle}],
]);

export { legacyRoom };
