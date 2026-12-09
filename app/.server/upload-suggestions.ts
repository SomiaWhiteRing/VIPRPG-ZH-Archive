import { listCreatorSuggestions } from "@/app/.server/db/creator-library";
import { readCharacterIndexStructure } from "@/app/.server/db/character-index";
import {
  listCharacterSuggestions,
  listPublicTags,
} from "@/app/.server/db/taxonomy-library";
import type { AppRuntime } from "@/app/.server/runtime";
import type { UploadSuggestions } from "@/app/upload/upload-types";
import { translate } from "@/lib/i18n/core";

export async function loadUploadSuggestions(runtime: AppRuntime, scope: "public" | "admin" = "public"): Promise<UploadSuggestions> {
  const [tags, characters, creators, characterIndex] = await Promise.all([
    listPublicTags(runtime, { limit: 120 }),
    listCharacterSuggestions(runtime),
    listCreatorSuggestions(runtime, scope),
    readCharacterIndexStructure(runtime),
  ]);
  return {
    tags: tags.map((tag) => ({
      value: tag.name,
      meta: translate(runtime.uiLocale, "upload.staff.works", { count: tag.workCount }),
    })),
    characters,
    characterIndex,
    creators,
  };
}
