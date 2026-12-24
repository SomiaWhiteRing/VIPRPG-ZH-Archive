import type { AppRuntime } from "@/app/.server/runtime";

// Only inspect the immutable segments once both full sequences are present.
// Never expose a list entry before validating its actual contents.
export async function pendingReplay(runtime: Pick<AppRuntime, "db">, id: string) {
  return runtime.db.prepare(`SELECT MAX(terminal_json) AS terminal_json
    FROM netplay_match_chunks WHERE match_id=?1
    AND NOT EXISTS (SELECT 1 FROM netplay_replay_catalog WHERE match_id=?1)
    AND NOT EXISTS (SELECT 1 FROM netplay_replay_recovery WHERE match_id=?1 AND variables_json IS NULL)
    GROUP BY match_id HAVING COUNT(terminal_json)=2 AND MIN(terminal_json)=MAX(terminal_json)
      AND COUNT(DISTINCT CASE WHEN end_reason='settled' THEN seat END)=2
      AND COUNT(CASE WHEN seat=1 THEN 1 END)=1+MAX(CASE WHEN seat=1 THEN seq END)
      AND COUNT(CASE WHEN seat=2 THEN 1 END)=1+MAX(CASE WHEN seat=2 THEN seq END)`
  ).bind(id).first<string>("terminal_json");
}
