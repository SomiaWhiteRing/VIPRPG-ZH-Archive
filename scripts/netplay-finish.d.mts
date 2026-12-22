export function createMatchFinish<Seat>(send: (seat: Seat, text: string) => void, onBoundary?: (match: number, phase: "start" | "end" | "abort", decision?: { status: number; frame?: number; first?: number; second?: number }) => void): {
  readonly playingMatch: number | undefined;
  reset(): void;
  restore(seat: Seat): void;
  receive(seat: Seat, peers: Seat[], text: string): void;
};
