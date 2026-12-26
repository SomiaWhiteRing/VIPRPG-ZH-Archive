export type PartyStore = {
  load(id: number, rules: number): Map<number, number>;
  commit(id: number, rules: number, key: number, expected: number, value: number): boolean;
};

export class PartyPool {
  constructor(options?: {limit?: number; maxBytes?: number; clock?: () => number; store?: PartyStore});
  connect(id: number, socket: WebSocket, account?: string): void;
}
