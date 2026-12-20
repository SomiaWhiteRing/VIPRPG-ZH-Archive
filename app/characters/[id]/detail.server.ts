import { characterName } from "@/lib/i18n/content-names";
import { getCurrentUser } from "@/app/.server/auth/current-user";
import { getPublicCharacterDetail } from "@/app/.server/db/character-detail";
import { listRootComments } from "@/app/.server/db/work-community";
import { throwNotFound } from "@/app/.server/http/page-response";
import { pickPageFields } from "@/app/.server/page-data";
import type { AppRuntime } from "@/app/.server/runtime";
import { CHARACTER_EDIT_PERMISSIONS, hasPermission } from "@/lib/authz/permissions";

const readCharacter = async (runtime: AppRuntime, rawId: string) => {
  const id = Number(rawId);
  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id <= 0)
    throwNotFound();
  const character = await getPublicCharacterDetail(runtime, id);
  if (!character) throwNotFound();
  return character;
};

export async function loadCharacterDetail(runtime: AppRuntime, rawId: string) {
  const character = await readCharacter(runtime, rawId);
  const user = await getCurrentUser(runtime);
  const canEdit = CHARACTER_EDIT_PERMISSIONS.some((permission) =>
    hasPermission(user, permission),
  );
  const comments = await listRootComments(
    runtime,
    { kind: "character", id: character.id },
    user?.id ?? null,
    null,
  );

  const pageMetadata = { title: characterName(runtime.uiLocale, character) };
  return {
    locale: runtime.uiLocale,
    character,
    user: pickPageFields(user, ["id"]),
    canEdit,
    comments,
    pageMetadata,
  };
}

export type CharacterDetailData = Awaited<ReturnType<typeof loadCharacterDetail>>;
