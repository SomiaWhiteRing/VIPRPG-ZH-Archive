export const communityHistoryPermissions = [
  "comment.manage_any",
  "timeline.status.moderate_any",
  "timeline.reply.moderate_any",
] as const;

export type CommunityHistoryKind = "comment" | "timeline_status" | "timeline_reply";

export function communityHistoryHref(kind: CommunityHistoryKind, id: number) {
  return `/admin/community-history?kind=${kind}&id=${id}`;
}
