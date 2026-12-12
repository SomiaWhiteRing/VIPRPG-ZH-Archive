import type { ComponentProps } from "react";
import { GameCredits } from "@/app/games/[id]/credits";
import { CreatorDetail } from "@/app/creators/[id]/detail";
import { Island, type DocumentLocation } from "./island";

// No client directive. Only the resulting HTML crosses the network.
export function Credits({ location, ...props }: ComponentProps<typeof GameCredits> & { location: DocumentLocation }) {
  return <Island {...location}><GameCredits {...props} /></Island>;
}

export function Creator({ location, ...props }: ComponentProps<typeof CreatorDetail> & { location: DocumentLocation }) {
  return <Island {...location}><CreatorDetail {...props} /></Island>;
}
