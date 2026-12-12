import type { ComponentProps } from "react";
import { CharactersView } from "@/app/characters/view";
import { Island, type DocumentLocation } from "./island";

export function Characters({ location, data }: { location: DocumentLocation; data: ComponentProps<typeof CharactersView> }) {
  return <Island {...location}><CharactersView {...data} /></Island>;
}
