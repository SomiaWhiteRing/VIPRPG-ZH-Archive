import { listHomeGameWorks } from "@/app/.server/db/game-library";
import { getForumRuntime } from "@/app/.server/forum/context";
import { homeTopics } from "@/app/.server/forum/public-queries";
import type { AppRuntime } from "@/app/.server/runtime";

import { getCurrentUser } from "@/app/.server/auth/current-user";

type Works = Awaited<ReturnType<typeof listHomeGameWorks>>;
const publicWorks = new WeakMap<D1Database, { version: string; works: Works }>();

export async function readHomePage(runtime: AppRuntime) {
  const viewer = await getCurrentUser(runtime);
  // A new discussion can invalidate the home document without changing any
  // game cards. Only the anonymous daily draw is shared across requests.
  const version = !viewer && runtime.homeWorksVersion;
  const previous = version && publicWorks.get(runtime.db);
  const [works, topics] = await Promise.all([
    previous && previous.version === version ? previous.works : listHomeGameWorks(runtime),
    homeTopics(getForumRuntime(runtime), viewer?.id),
  ]);
  if (version) publicWorks.set(runtime.db, { version, works });
  return { ...works, topics };
}

export type HomePageData = Awaited<ReturnType<typeof readHomePage>>;
