export type PartyStore = {
  load(id: number, rules: number): Map<number, number>;
  commit(id: number, rules: number, key: number, expected: number, value: number): boolean;
};

export class PartyPool {
  constructor(options?: {
    limit?: number; maxBytes?: number; clock?: () => number; store?: PartyStore;
    mapLimits?: Record<string, {
      capacity?: number; zoneCapacity?: number; zones?: Record<string, number>; rules?: number;
    }>;
    batch?: boolean; rollbackBatch?: boolean; snapshots?: boolean; deliveryAcks?: boolean;
    traffic?: {roomRate?: number; roomBandwidth?: number; rate?: number; bandwidth?: number};
  });
  connect(id: number, socket: WebSocket, account?: string, team?: number,
    grant?: {rules?: number; init: boolean; expires?: number}): void;
}
