import { DurableObject } from "cloudflare:workers";

type Scan = { visits: [string, number][]; until: number };

// Count bursts in memory. Only an active block needs to survive hibernation.
export class ProfileScan extends DurableObject<CloudflareEnv> {
  private scan: Scan = { visits: [], until: 0 };

  constructor(ctx: DurableObjectState, env: CloudflareEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.scan.until = (await ctx.storage.get<Scan>("scan"))?.until ?? 0;
    });
  }

  async visit(uid: string): Promise<number> {
    const now = Date.now();
    if (this.scan.until > now) return Math.ceil((this.scan.until - now) / 1000);
    this.scan.visits = this.scan.visits.filter(([id, at]) => id !== uid && at > now - 60_000);
    this.scan.visits.push([uid, now]);
    if (this.scan.visits.length > 5) {
      this.scan.visits = [];
      this.scan.until = now + 60_000;
      await Promise.all([
        this.ctx.storage.put("scan", this.scan),
        this.ctx.storage.setAlarm(this.scan.until),
      ]);
      return 60;
    }
    return 0;
  }

  async alarm() {
    if (this.scan.until > Date.now()) await this.ctx.storage.setAlarm(this.scan.until);
    else await this.ctx.storage.delete("scan");
  }
}
