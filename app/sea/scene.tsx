import { useEffect } from "react";
import { createBrowserRouter, createMemoryRouter, Outlet, RouterProvider, useLoaderData, useRevalidator } from "react-router";
import { useFocusVisible } from "react-aria/useFocusVisible";
import { DEFAULT_COLOR_THEME } from "@/lib/account-preferences";
import { androidNotificationBridge, androidNotificationRequest } from "@/lib/browser/android-notifications";
import { translate } from "@/lib/i18n/core";
import type { UiLocale } from "@/lib/i18n/locale";
import { UiLocaleContext } from "@/lib/i18n/react";
import { requestPageData } from "@/lib/ui/api-response";
import { pageMetaDescriptors } from "@/lib/ui/page-metadata";
import { SiteAnalytics } from "@/app/components/site-analytics";
import { GameStorageBoundary } from "@/app/components/game-storage-boundary";
import { InboxIndicator } from "@/app/components/inbox-indicator";
import { ToastProvider } from "@/app/components/ui/toast";
import type { loader as rootLoader } from "@/app/root.server";
import EternalSeaPage, { links } from "./page";

type Root = Awaited<ReturnType<typeof rootLoader>>;

export function sceneHead(locale: UiLocale) {
  const tags = pageMetaDescriptors({ title: translate(locale, "sea.title"), description: translate(locale, "sea.description") }, undefined, locale);
  return <>
    {tags.map((tag, i) => "title" in tag ? <title key={i}>{String(tag.title)}</title>
      : "name" in tag && "content" in tag ? <meta key={i} name={String(tag.name)} content={String(tag.content)} /> : null)}
    {links().map((link, i) => <link key={i} {...link} />)}
  </>;
}

function SeaRoot() {
  const { uiLocale, session, analytics } = useLoaderData<Root>();
  const { isFocusVisible } = useFocusVisible();
  const { revalidate } = useRevalidator();
  useEffect(() => {
    document.documentElement.dataset.focusVisible = String(isFocusVisible);
  }, [isFocusVisible]);
  useEffect(() => {
    document.documentElement.lang = uiLocale;
    document.documentElement.dataset.theme = session?.preferences.colorTheme ?? DEFAULT_COLOR_THEME;
    if (session && session.preferences.uiLanguage !== "auto") return;
    const change = () => { void revalidate(); };
    window.addEventListener("languagechange", change);
    return () => window.removeEventListener("languagechange", change);
  }, [uiLocale, session, revalidate]);
  useEffect(() => {
    if (androidNotificationBridge()) void androidNotificationRequest("state", { userId: session?.id ?? 0 })
      .catch(error => console.error("Android notification account sync failed", error));
  }, [session?.id]);
  return <UiLocaleContext.Provider value={uiLocale}>
    <ToastProvider>
      <InboxIndicator initialUnread={session?.unread ?? 0} initialMessagesUnread={session?.messagesUnread ?? 0} enabled={!!session}>
        <SiteAnalytics config={analytics} embedded={false} />
        <GameStorageBoundary />
        <Outlet />
      </InboxIndicator>
    </ToastProvider>
  </UiLocaleContext.Provider>;
}

// Direct documents only. In-app navigation and embedded views use the normal
// site router with the very same page component and loader data.
export function scene(loaderData: Record<string, unknown>) {
  const routes = [{
    id: "root", path: "/", Component: SeaRoot,
    loader: async ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      url.pathname = "/sea.data";
      url.searchParams.set("_routes", "root");
      const data = await requestPageData<{ loaderData: { root: Root } }>(new Request(url, request));
      return data.loaderData.root;
    },
    children: [{ id: "sea/page", path: "sea", Component: EternalSeaPage }],
  }];
  const router = import.meta.env.SSR
    ? createMemoryRouter(routes, { initialEntries: ["/sea"], hydrationData: { loaderData } })
    : createBrowserRouter(routes, { hydrationData: { loaderData } });
  return <RouterProvider router={router} />;
}
