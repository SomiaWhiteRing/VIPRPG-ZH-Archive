import { requirePagePermission } from "@/app/.server/auth/authorize";
import { getD1 } from "@/app/.server/db/d1";
import { forumImageCleanupSql } from "@/app/.server/forum/image-storage";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { forumPage } from "@/lib/forum";
import type { LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { searchParams } = routeInput(args);

  await requirePagePermission(
    runtime,
    "/admin/discussions/images",
    "forum.content.moderate_any",
  );
  const page = forumPage((await searchParams).page);
  const rows = await getD1(runtime)
    .prepare(
      `SELECT i.id,i.status,i.created_at,u.display_name AS author,p.topic_id,p.post_number FROM forum_images i JOIN users u ON u.id=i.user_id LEFT JOIN forum_posts p ON p.id=i.post_id WHERE i.status IN('ready','failed','cleanup','uncertain','uploading') AND ${forumImageCleanupSql} ORDER BY i.created_at DESC,i.id LIMIT 51 OFFSET ?`,
    )
    .bind((page - 1) * 50)
    .all<{
      id: string;
      status: string;
      created_at: string;
      author: string;
      topic_id: number | null;
      post_number: number | null;
    }>();

  return { page, rows, locale: runtime.uiLocale };
}
