import { createContext } from "react";

// The server can supply the anonymous chrome from the same immutable build.
export const DocumentFragmentContext = createContext<"capture" | "fragment" | null>(null);
export const PublicCardSlots = createContext<ReadonlyMap<number, string | null> | null>(null);
