import { DurableObject } from "cloudflare:workers";

type Scan = { visits: [string, number][]; until: number };

// One actor per source and colo. The 60s window lives in DO memory to avoid per-view SQLite writes.
export class ProfileScan extends DurableObject {
  private scan: Scan = { visits: [], until: 0 };

  visit(uid: string): number {
    const now = Date.now();
    if (this.scan.until > now) return Math.ceil((this.scan.until - now) / 1000);
    this.scan.visits = this.scan.visits.filter(([id, at]) => id !== uid && at > now - 60_000);
    this.scan.visits.push([uid, now]);
    if (this.scan.visits.length > 5) {
      this.scan.visits = [];
      this.scan.until = now + 60_000;
      return 60;
    }
    return 0;
  }

  async alarm() {
    await this.ctx.storage.delete("scan");
  }
}
