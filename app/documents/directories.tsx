import type { ComponentProps } from "react";
import { CreatorsView } from "@/app/creators/view";
import { CatalogsView } from "@/app/catalogs/view";
import { Island, type DocumentLocation } from "./island";

export function Creators({ location, data }: { location: DocumentLocation; data: ComponentProps<typeof CreatorsView> }) {
  return <Island {...location}><CreatorsView {...data} /></Island>;
}

export function Catalogs({ location, data }: { location: DocumentLocation; data: ComponentProps<typeof CatalogsView> }) {
  return <Island {...location}><CatalogsView {...data} /></Island>;
}
