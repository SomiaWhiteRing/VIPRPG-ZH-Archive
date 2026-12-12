import type { ComponentProps } from "react";
import { ResourcesView } from "@/app/resources/view";
import { Island, type DocumentLocation } from "./island";

export function Resources({ location, data }: { location: DocumentLocation; data: ComponentProps<typeof ResourcesView> }) {
  return <Island {...location}><ResourcesView {...data} /></Island>;
}
