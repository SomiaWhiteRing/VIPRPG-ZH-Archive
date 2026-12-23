import { getCloudflareEnv } from "@/app/.server/cloudflare/env";
import type { AppRuntime } from "@/app/.server/runtime";

export function getD1(runtime: AppRuntime): D1Database {
  return getCloudflareEnv(runtime).DB;
}

// Use indexed IN probes for ordinary lists. Switch to one JSON parameter only
// when the list would exceed the statement's remaining D1 binding budget.
export function d1List(values: readonly (number | string)[], limit = 100) {
  return values.length > limit
    ? { sql: "SELECT value FROM json_each(?)", binds: [JSON.stringify(values)] }
    : { sql: values.map(() => "?").join(","), binds: values };
}
