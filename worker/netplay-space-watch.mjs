import { Buffer } from "node:buffer";
import { seatMember, SpectatorRoom, watchDirectoryClient } from "../scripts/netplay-spectators.mjs";

// The two integers in the v1 recording are opaque per-seat loadouts. A title
// validates its own choices before launching. Never evaluate a game script here.
function readDuel(start) {
  if (!start || !Number.isSafeInteger(start.seed) || start.seed < -2147483648 || start.seed > 2147483647 ||
      !Number.isInteger(start.map) || start.map < 1 || start.map > 9999 ||
      !Array.isArray(start.fighters) || start.fighters.length !== 2 ||
      !start.fighters.every(n => Number.isInteger(n) && n >= 0 && n <= 9999999) ||
      !Number.isInteger(start.rounds) || start.rounds < 1 || start.rounds > 255) return;
  return {seed: start.seed, map: start.map, fighters: start.fighters, rounds: start.rounds};
}

// Each Durable Object is already scoped to one netplay space. Use its existing
// directory, room lifetime, password checks and seat order for the feed too.
export function spaceWatch(rooms, stale, refresh) {
  const pool = {rooms};
  return {
    connect(socket, userId) {
      const receive = watchDirectoryClient(socket, {pool, account: {userId}}, stale);
      socket.addEventListener("message", ({data}) => {
        if (typeof data === "string") {
          if (data.length <= 16384 && data.startsWith("watch:")) receive(data, false);
        } else if (data instanceof ArrayBuffer && data.byteLength <= 1200) {
          receive(Buffer.from(data), true);
        }
      });
    },
    member(roomId, userId, key) {
      return seatMember({roomId, pool, account: {userId}}, key);
    },
    attach(id, peers) {
      return new SpectatorRoom({id, pool, get seats() { return new Set(peers.values()); }}, refresh, readDuel);
    },
  };
}
