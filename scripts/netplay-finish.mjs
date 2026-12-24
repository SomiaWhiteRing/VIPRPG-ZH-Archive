import { validResult } from "./netplay-session.mjs";

const prefix = "room:finish:";
const utf8 = new TextEncoder();

export function createMatchFinish(send, onBoundary) {
  const starts = new Map();
  let active;

  const message = (seat, value) => send(seat, prefix + JSON.stringify(value));
  const restore = seat => {
    if (!active) return;
    const { match, seats, enabled, reports, decision } = active;
    if (!seats.includes(seat)) return;
    message(seat, { type: "ready", match, enabled });
    if (decision) message(seat, decision);
    else {
      const remote = reports.get(seats.find(peer => peer !== seat));
      if (remote) message(seat, remote.repair);
    }
  };

  return {
    get playingMatch() {
      return active?.enabled && !active.decision ? active.match : undefined;
    },
    reset() {
      starts.clear();
      active = undefined;
    },
    restore,
    receive(seat, peers, text) {
      if (peers.length !== 2 || text.length > 2048 || utf8.encode(text).length > 2048) return;
      let data;
      try { data = JSON.parse(text.slice(prefix.length)); } catch { return; }
      const { type, match } = data ?? {};
      if (!Number.isSafeInteger(match) || match < 1 || match > 0x7fffffff) return;
      if (type === "start" && typeof data.enabled === "boolean") {
        if (active?.match === match) {
          restore(seat);
          return;
        }
        if (active?.enabled && !active.decision) return;
        starts.set(seat, data);
        if (!peers.every(peer => starts.get(peer)?.match === match)) return;
        active = { match, seats: peers, enabled: peers.every(peer => starts.get(peer).enabled),
          custom: peers.every(peer => starts.get(peer).custom === true),
          reports: new Map(), decision: undefined };
        for (const peer of peers) restore(peer);
        if (active.enabled) onBoundary?.(match, "start");
        return;
      }
      if (!active?.enabled || active.match !== match || !active.seats.includes(seat)) return;
      if (active.decision) {
        message(seat, active.decision);
        return;
      }
      if (type === "abort") {
        active.decision = { type: "decision", match, status: -1, reason: "finish_timeout" };
      } else if (type === "terminal") {
        const { frame, first, second, inputs } = data;
        if (!Number.isSafeInteger(frame) || frame < 0 || frame > 0x7fffffff ||
            ![first, second].every(score => Number.isInteger(score) && score >= 0 && score <= 255) ||
            !Array.isArray(inputs) || inputs.length > Math.min(frame, 192) ||
            !inputs.every(input => Number.isInteger(input) && input >= 0 && input <= 255)) return;
        const { outcome } = data;
        const repair = { type, match, frame, first, second, inputs };
        const valid = validResult(outcome, first, second, active.custom);
        if (!active.reports.has(seat)) active.reports.set(seat, {repair, outcome, valid});
        const other = active.seats.find(peer => peer !== seat);
        message(other, active.reports.get(seat).repair);
        if (active.reports.size === 2) {
          const [left, right] = active.reports.values();
          const a = left.repair, b = right.repair;
          const agrees = left.valid && right.valid && a.frame === b.frame && a.first === b.first && a.second === b.second &&
            (!left.outcome || !right.outcome || left.outcome === right.outcome);
          active.decision = agrees ? { type: "decision", match, status: 1, frame: a.frame, first: a.first, second: a.second, outcome: left.outcome ?? right.outcome }
            : { type: "decision", match, status: -1, reason: "finish_mismatch" };
        }
      }
      if (active.decision) {
        onBoundary?.(match, active.decision.status === 1 ? "end" : "abort", active.decision);
        for (const peer of active.seats) message(peer, active.decision);
      }
    },
  };
}
