import type { LoaderFunctionArgs } from "react-router";
import { requireAccountUser } from "@/app/.server/auth/account-user";
import { readInteractionRestrictions } from "@/app/.server/db/interaction-restrictions";
import { listDirectMessages } from "@/app/.server/db/messages";
import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { runtimeContext } from "@/app/.server/router-context";
import { HttpError } from "@/lib/http";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const userId = parsePageId(args.params.userId ?? "");
  const user = await requireAccountUser(runtime, `/me/messages/${userId}`);
  try {
    const [initial, interactionRestrictions] = await Promise.all([
      listDirectMessages(runtime, user, userId),
      readInteractionRestrictions(runtime.db, user.id, userId),
    ]);
    return { locale: runtime.uiLocale, viewerId: user.id, initial, interactionRestrictions };
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throwNotFound();
    throw error;
  }
}
