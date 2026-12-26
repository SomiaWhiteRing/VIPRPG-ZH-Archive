// Accept only data-channel ICE candidates. Reject service ports, arbitrary
// DNS names and malformed address tokens on both SDP and trickled paths.
function acceptableCandidate(line) {
  if (typeof line !== "string" || line.length > 1024 || /[\r\n\0]/.test(line)) return false;
  const [foundation, component, protocol, priority, address, port, kind, type] = line.split(/ +/);
  if (!/^candidate:[a-zA-Z0-9+/]{1,32}$/.test(foundation) || component !== "1" ||
      protocol?.toLowerCase() !== "udp" || !/^\d{1,10}$/.test(priority) ||
      !/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 ||
      kind !== "typ" || !["host", "srflx", "prflx"].includes(type)) return false;
  if (/^[a-f0-9-]{8,63}\.local$/i.test(address)) return type === "host";
  if (/^[0-9a-f:]+$/i.test(address) && address.includes(":")) {
    try { new URL("http://[" + address + "]"); } catch { return false; }
    return address !== "::" && !/^ff/i.test(address);
  }
  const parts = address.split(".");
  return parts.length === 4 && parts.every(v => /^(0|[1-9]\d{0,2})$/.test(v) && Number(v) <= 255) &&
    Number(parts[0]) > 0 && Number(parts[0]) < 224 && !(parts[0] === "169" && parts[1] === "254");
}

// An optional prediction path. Bind each channel to two admitted players,
// never to a claimed sender or to the public room number. Nothing travelling
// on these links is used as confirmed input, even when the relay is slow.
export class PartyRoutes {
  constructor(match, players, send) {
    this.match = match;
    this.send = send;
    this.links = new Map();
    const seats = players.filter(p => p.hybrid && !p.role);
    if (seats.length < 2) return;
    // Full mesh for small parties. Bound signalling and per-client upload
    // even if the game lets hundreds of players into one room.
    for (const [i, player] of seats.entries()) {
      const links = new Map();
      for (const offset of [-2, -1, 1, 2]) {
        const peer = seats[(i + seats.length + offset) % seats.length];
        if (peer !== player) links.set(peer.seat, {peer, candidates: 0, last: -Infinity});
      }
      this.links.set(player, links);
      send(player, {op: "route", kind: "peers", match, seats: [...links.keys()]});
    }
  }

  receive(player, data, now) {
    const {match, to, kind, seq} = data;
    const link = this.links.get(player)?.get(to);
    if (match !== this.match || !link || !link.peer.socket) return;
    const packet = {op: "route", match, from: player.seat, kind};
    if (kind === "signal") {
      const {description, candidate} = data.value ?? {};
      if (description) {
        // One fixed negotiation per pair. Do not forward arbitrary signalling
        // objects, media streams, endpoint URLs, identity or credentials.
        const {sdp, type} = description;
        if (link.described || type !== (player.seat < to ? "offer" : "answer") ||
            typeof sdp !== "string" || sdp.length > 1600 || !/^m=application /m.test(sdp) ||
            /^m=(?!application )/m.test(sdp) || sdp.split(/[\r\n]+/).some(line =>
              /^a=candidate:/i.test(line) && !acceptableCandidate(line.slice(2)))) return;
        packet.value = {description: {type, sdp}};
        link.described = true;
      } else {
        if (!link.described || link.candidates >= 16 || !candidate) return;
        const {candidate: text, sdpMid, sdpMLineIndex, usernameFragment} = candidate;
        if (!acceptableCandidate(text) ||
            (sdpMid != null && (typeof sdpMid !== "string" || sdpMid.length > 64)) ||
            (sdpMLineIndex != null && sdpMLineIndex !== 0) ||
            (usernameFragment != null && (typeof usernameFragment !== "string" || usernameFragment.length > 256))) return;
        packet.value = {candidate: {candidate: text, sdpMid, sdpMLineIndex, usernameFragment}};
        link.candidates++;
      }
    } else {
      if (!Number.isInteger(seq) || seq < 1 || seq > 0x7fffffff) return;
      if (kind === "ping") {
        if (now - link.last < 80) return;
        link.last = now;
        this.links.get(link.peer).get(player.seat).reply = seq;
      } else if (kind === "pong" && seq === link.reply) link.reply = null;
      else return;
      packet.seq = seq;
    }
    this.send(link.peer, packet);
  }
}
