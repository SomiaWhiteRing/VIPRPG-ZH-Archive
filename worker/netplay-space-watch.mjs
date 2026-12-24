import { Buffer } from "node:buffer";
import { legacyRoom } from "../scripts/netplay-session.mjs";
import { seatMember, SpectatorRoom, watchDirectoryClient } from "../scripts/netplay-spectators.mjs";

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
      return new SpectatorRoom({id, pool, get seats() { return new Set(peers.values()); }}, refresh, legacyRoom);
    },
  };
}
