import { DurableObject } from "cloudflare:workers";

type Scan = { visits: [string, number][]; until: number };

// One actor per source and colo. An alarm discards the short-lived window.
export class ProfileScan extends DurableObject {
  async visit(uid: string): Promise<number> {
    const now = Date.now();
    const scan = await this.ctx.storage.get<Scan>("scan") ?? { visits: [], until: 0 };
    if (scan.until > now) return Math.ceil((scan.until - now) / 1000);
    scan.visits = scan.visits.filter(([id, at]) => id !== uid && at > now - 60_000);
    scan.visits.push([uid, now]);
    if (scan.visits.length > 5) {
      scan.visits = [];
      scan.until = now + 60_000;
    }
    await Promise.all([this.ctx.storage.put("scan", scan), this.ctx.storage.setAlarm(now + 60_000)]);
    return scan.until > now ? 60 : 0;
  }

  async alarm() {
    const scan = await this.ctx.storage.get<Scan>("scan");
    if (!scan) return;
    const expires = Math.max(scan.until, ...scan.visits.map(([, at]) => at + 60_000));
    if (expires > Date.now()) await this.ctx.storage.setAlarm(expires);
    else await this.ctx.storage.delete("scan");
  }
}
