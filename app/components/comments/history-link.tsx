import { useRouteLoaderData } from "react-router";
import type { loader as rootLoader } from "@/app/root";
import { LocaleLink as Link } from "@/app/components/ui/locale-link";
import { communityHistoryHref } from "@/lib/community-history";
import { useMessages } from "@/lib/i18n/react";

export function CommentHistoryLink({ id, deleted = false }: { id: number; deleted?: boolean }) {
  const t = useMessages();
  const session = useRouteLoaderData<typeof rootLoader>("root")?.session;
  if (!session?.permissionKeys.includes("comment.manage_any")) return null;
  return <Link to={communityHistoryHref("comment", id)} prefetch="none" target="_blank" rel="noopener noreferrer"
    className="inline-flex min-h-8 items-center px-1 text-xs text-primary hover:underline">
    {t(deleted ? "forum.history.viewDeleted" : "admin.audit.history")}
  </Link>;
}
