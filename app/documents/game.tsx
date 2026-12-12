import type { ComponentProps } from "react";
import { GameDetail } from "@/app/games/[id]/detail";
import { Interactive } from "./interactive";
import type { DocumentLocation } from "./island";

export function Game({ location, ...props }: ComponentProps<typeof GameDetail> & { location: DocumentLocation }) {
  return <Interactive {...location}><GameDetail {...props} /></Interactive>;
}
