import { CharacterDetail } from "@/app/characters/[id]/detail";
import type { CharacterDetailData } from "@/app/characters/[id]/detail.server";
import { Interactive } from "./interactive";
import type { DocumentLocation } from "./island";

export function Character({ location, data }: { location: DocumentLocation; data: CharacterDetailData }) {
  return <Interactive {...location}><CharacterDetail data={data} /></Interactive>;
}
