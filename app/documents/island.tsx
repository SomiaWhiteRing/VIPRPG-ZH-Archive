import { useEffect, useState, type ReactNode } from "react";
import { createMemoryRouter, createPath, RouterProvider } from "react-router";
import { UiLocaleContext } from "@/lib/i18n/react";
import type { UiLocale } from "@/lib/i18n/locale";

export type DocumentLocation = { path: string; locale: UiLocale };

// Each island uses the site's existing link, locale and anonymous preference
// hooks. Document changes belong to the browser, never to a second SPA.
export function Island({ path, locale, children }: DocumentLocation & { children: ReactNode }) {
  const [router] = useState(() => createMemoryRouter([
    { id: "root", path: "*", element: children },
  ], {
    initialEntries: [path + (typeof window === "undefined" ? "" : window.location.hash)],
    hydrationData: { loaderData: { root: { session: null, uiLocale: locale } } },
  }));
  useEffect(() => router.subscribe(({ location, historyAction }) => {
    const href = createPath(location);
    if (href === createPath(window.location)) return;
    if (historyAction === "REPLACE" && location.pathname === window.location.pathname) {
      window.history.replaceState(window.history.state, "", href);
    } else {
      window.location.assign(href);
    }
  }), [router]);
  return <UiLocaleContext.Provider value={locale}><RouterProvider router={router} /></UiLocaleContext.Provider>;
}
