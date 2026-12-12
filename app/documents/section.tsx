import { createContext, useContext, useId, type ReactNode } from "react";

// The server supplies a request-scoped registry. On the client these are
// ordinary React children, including the same sibling positions for useId.
export const SectionContext = createContext<((key: string) => { index: number; hit: boolean }) | null>(null);

export function SharedSection({ name, inputs, children }: {
  name: string; inputs: unknown; children: ReactNode;
}) {
  const register = useContext(SectionContext);
  const id = useId();
  const slot = register?.(JSON.stringify([name, id, inputs]));
  return <>
    {slot && <template data-section-start={slot.index} />}
    {!slot?.hit && children}
    {slot && <template data-section-end={slot.index} />}
  </>;
}
