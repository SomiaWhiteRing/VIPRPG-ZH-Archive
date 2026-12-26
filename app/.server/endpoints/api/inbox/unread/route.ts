import { requireSessionData } from "@/app/.server/auth/guards";
import { unreadPollColumns } from "@/app/.server/db/inbox";
import type { AppRuntime } from "@/app/.server/runtime";
import { json, jsonError } from "@/lib/http";

export async function GET(runtime: AppRuntime, request: Request) {
  try {
    const auth = await requireSessionData<{ unread: number; messagesUnread: number }>(runtime, request, unreadPollColumns);
    if ("response" in auth) return auth.response;
    return json(auth.data);
  } catch (error) {
    return jsonError("Inbox unread count failed", error);
  }
}
