export function createMatchFinish<Seat>(send: (seat: Seat, text: string) => void, onBoundary?: (match: number, phase: "start" | "end") => void): {
  readonly playingMatch: number | undefined;
  reset(): void;
  restore(seat: Seat): void;
  receive(seat: Seat, peers: Seat[], text: string): void;
};
