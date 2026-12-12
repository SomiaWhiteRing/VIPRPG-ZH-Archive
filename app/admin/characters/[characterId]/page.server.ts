import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { type LoaderFunctionArgs } from "react-router";
import { requireAnyPagePermission } from "@/app/.server/auth/authorize";
import { readCharacterIndex } from "@/app/.server/db/character-index";
import { getCharacterPortraitLibraryForAdmin } from "@/app/.server/db/character-portrait-library";
import { getCharacterForAdminEdit, listCharactersForAdmin } from "@/app/.server/db/taxonomy-library";
import { CHARACTER_DETAIL_PERMISSIONS, hasPermission } from "@/lib/authz/permissions";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const { characterId: rawCharacterId } = await params;
  const characterId = parsePageId(rawCharacterId);
  const adminUser = await requireAnyPagePermission(
    runtime,
    `/admin/characters/${characterId}`,
    CHARACTER_DETAIL_PERMISSIONS,
  );
  const canEdit = hasPermission(adminUser, "character.metadata.update_any");
  const canMerge = hasPermission(adminUser, "character.merge_any");
  const canManagePortrait = hasPermission(
    adminUser,
    "character.portrait.manage_any",
  );
  const canUploadPortrait = hasPermission(
    adminUser,
    "character.portrait.upload",
  );
  const [character, candidates, portraitLibrary, characterIndex] =
    await Promise.all([
      getCharacterForAdminEdit(runtime, characterId),
      listCharactersForAdmin(runtime, 2000),
      getCharacterPortraitLibraryForAdmin(runtime, characterId),
      readCharacterIndex(runtime),
    ]);

  if (!character) {
    throwNotFound();
  }

  return {
    adminUser: pickPageFields(adminUser, ["id", "status", "permissionKeys"]),
    canEdit,
    canMerge,
    canManagePortrait,
    canUploadPortrait,
    character,
    candidates,
    portraitLibrary,
    characterIndex,
    locale: runtime.uiLocale,
  };
}
