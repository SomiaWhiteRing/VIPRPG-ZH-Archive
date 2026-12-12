import { requireAnyPagePermission } from "@/app/.server/auth/authorize";
import { getPublicCreatorDetail } from "@/app/.server/db/creator-library";
import { throwNotFound } from "@/app/.server/http/page-response";
import { parsePositiveId } from "@/app/.server/http/request";
import { runtimeContext } from "@/app/.server/router-context";
import { CREATOR_PUBLIC_EDIT_PERMISSIONS } from "@/lib/authz/creator-permissions";
import type { LoaderFunctionArgs } from "react-router";

export async function loader({ context, params }: LoaderFunctionArgs) {
  const runtime = context.get(runtimeContext);
  const id = parsePositiveId(params.id ?? "", "creator id");
  await requireAnyPagePermission(runtime, `/creators/${id}/edit`, CREATOR_PUBLIC_EDIT_PERMISSIONS);
  const creator = await getPublicCreatorDetail(runtime, id);
  if (!creator) throwNotFound();
  return { locale: runtime.uiLocale, creator: { id: creator.id, name: creator.name, aliases: creator.aliases, links: creator.links, bio: creator.bio, avatarBlobSha256: creator.avatarBlobSha256 } };
}
