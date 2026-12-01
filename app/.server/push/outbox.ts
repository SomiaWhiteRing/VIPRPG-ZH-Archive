import type { VapidKeys } from "@block65/webcrypto-web-push";
import type { WebPushJob } from "@/lib/push";
import type { AppRuntime } from "../runtime";

export type NotificationWriter = Pick<AppRuntime, "db"> & Partial<Pick<AppRuntime, "env" | "execution">>;

export function webPushConfiguration(env: CloudflareEnv): (VapidKeys & { queue: Queue<WebPushJob> }) | null {
  const queue = (env as CloudflareEnv & { WEB_PUSH_QUEUE?: Queue<WebPushJob> }).WEB_PUSH_QUEUE;
  if (env.WEB_PUSH_ENABLED !== "true" || !queue || !env.WEB_PUSH_PUBLIC_KEY || !env.WEB_PUSH_PRIVATE_KEY || !env.WEB_PUSH_SUBJECT) return null;
  return { publicKey: env.WEB_PUSH_PUBLIC_KEY, privateKey: env.WEB_PUSH_PRIVATE_KEY, subject: env.WEB_PUSH_SUBJECT, queue };
}

// D1 runs the two watermarks and the business writes in one transaction.
export async function notificationBatch<T = Record<string, unknown>>(runtime: NotificationWriter, statements: D1PreparedStatement[]) {
  const { env, execution, db } = runtime;
  if (!env || !execution || !webPushConfiguration(env)) return db.batch<T>(statements);
  const watermark = db.prepare("SELECT COALESCE(MAX(id),0) AS last_id FROM web_push_outbox");
  const results = await db.batch<T | { last_id: number }>([watermark, ...statements, watermark]);
  const first = (results[0].results[0] as { last_id: number }).last_id;
  const last = (results[results.length - 1].results[0] as { last_id: number }).last_id;
  if (last > first) execution.waitUntil(enqueueWebPush(env, first, last).catch(error => console.error("Web Push enqueue failed", error)));
  return results.slice(1, -1) as D1Result<T>[];
}

export async function enqueueWebPush(env: CloudflareEnv, after = 0, through = Number.MAX_SAFE_INTEGER) {
  const config = webPushConfiguration(env);
  if (!config) return;
  // Scheduled recovery and previously queued drain jobs also use this path.
  const { results } = await env.DB.prepare(`SELECT id,kind,event_id FROM web_push_outbox
    WHERE id>? AND id<=? ORDER BY id LIMIT 100`).bind(after, through)
    .all<{ id: number; kind: "inbox" | "messages"; event_id: number }>();
  if (!results.length) return;
  const selected = results.slice(0, 99);
  const jobs: MessageSendRequest<WebPushJob>[] = selected.map(row => ({ body: { kind: row.kind, id: row.event_id } }));
  if (selected.length < results.length)
    jobs.push({ body: { kind: "drain", after: selected[selected.length - 1].id, through } });
  await config.queue.sendBatch(jobs);
  await env.DB.prepare("DELETE FROM web_push_outbox WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(selected.map(row => row.id))).run();
}
