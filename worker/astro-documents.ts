import type { AppRuntime } from "../app/.server/runtime";
import { loadGameDetail } from "../app/games/[id]/detail.server";
import { loadCreatorDetail } from "../app/creators/[id]/detail.server";
import { loadCharacterDetail } from "../app/characters/[id]/detail.server";
import { renderDocument } from "virtual:astro-documents";
import { readHomePage } from "../app/.server/home-page-data";
import { characterIndexStamp, readCharacterIndex } from "../app/.server/db/character-index";
import { readCreatorsPage } from "../app/.server/creators-page";
import { listCatalogs } from "../app/.server/db/catalogs";
import { listPublicResources } from "../app/.server/resources/data";

const loaders = { games: loadGameDetail, creators: loadCreatorDetail, characters: loadCharacterDetail };

export async function renderIndex(runtime: AppRuntime, path: string) {
  const locale = runtime.uiLocale;
  const data = path === "/" || path === "/explore" ? { locale, ...await readHomePage(runtime) }
    : path === "/characters" ? { locale, stamp: await characterIndexStamp(runtime), data: await readCharacterIndex(runtime), query: "", canEdit: false, canEditIndex: false }
    : path === "/creators" ? await readCreatorsPage(runtime, {})
    : path === "/catalogs" ? { locale, catalogs: await listCatalogs(runtime), isLoggedIn: false }
    : path === "/resources" ? { locale, resources: await listPublicResources(runtime) }
    : null;
  if (!data) throw new Error("Unknown public index");
  const response = await renderDocument(runtime.request, { data });
  response.headers.append("Server-Timing", "astro;desc=index");
  return response;
}

// PublicReadModels has already checked visibility. A concurrent removal must
// still get the site's normal 404 document, never a successful cached page.
export async function renderDetail(runtime: AppRuntime, section: keyof typeof loaders, id: string) {
  const data = await loaders[section](runtime, id).catch(error => {
    if (error instanceof Response && error.status === 404) return null;
    throw error;
  });
  if (!data) return;
  if ("character" in data) data.character.works = data.character.works.filter(work => work.audience === "public");
  const response = await renderDocument(runtime.request, { data });
  response.headers.append("Server-Timing", "astro;desc=detail");
  return response;
}
