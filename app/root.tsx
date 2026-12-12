import { SharedSection } from "./documents/section";
import { pageMetaDescriptors } from "@/lib/ui/page-metadata";
import { copyFaceEmojis } from "@/app/components/emojis/client";
import type { MetaFunction } from "react-router";
import { useFocusVisible } from "react-aria/useFocusVisible";
import { useEffect, useState, useSyncExternalStore } from "react";
import { androidNotificationBridge, androidNotificationRequest } from "@/lib/browser/android-notifications";
import { DEFAULT_COLOR_THEME, type ColorTheme } from "@/lib/account-preferences";
import { isRouteErrorResponse, Outlet, useLoaderData, useLocation, useNavigate, useRevalidator, useRouteError, useRouteLoaderData } from "react-router";
import { InboxIndicator } from "./components/inbox-indicator";
import { SiteAnalytics } from "./components/site-analytics";
import { SiteFooter } from "./components/site-footer";
import { LoginLink, SiteHeaderNav } from "./components/site-header-nav";
import { BackToTop } from "./components/back-to-top";
import { usePageLayout } from "./components/use-page-layout";
import { GameStorageBoundary } from "./components/game-storage-boundary";
import { NavigationProgress } from "./components/ui/navigation-progress";
import { PageScrollRestoration } from "./components/ui/anchor-navigation";
import { ToastProvider } from "./components/ui/toast";
import { ConfirmProvider } from "./components/ui/confirm-provider";
import { ColorThemePreviewContext } from "./components/color-theme-preview";
import { DEFAULT_UI_LOCALE, parseUiLocale, RAKUEN_LOCALE_MESSAGE, UI_LOCALE_PARAM } from "@/lib/i18n/locale";
import { UiLocaleContext, useMessages } from "@/lib/i18n/react";
import { LocaleLink as Link } from "./components/ui/locale-link";
import "./globals.css";
import type { loader } from "./root.server";
export type { loader } from "./root.server";

export { shouldRevalidateRoot as shouldRevalidate } from "@/lib/ui/route-revalidation";

const subscribeFrame = () => () => {};

const frameSnapshot = () => window.self !== window.top;

export const meta: MetaFunction<typeof loader> = ({ error, loaderData, location }) =>
  pageMetaDescriptors(undefined, error,
    parseUiLocale(new URLSearchParams(location.search).get(UI_LOCALE_PARAM)) ?? loaderData?.uiLocale ?? DEFAULT_UI_LOCALE);

export function Layout({ children }: { children: React.ReactNode }) {
  const { hideBackToTop } = usePageLayout();
  const { isFocusVisible } = useFocusVisible();
  const root = useRouteLoaderData<typeof loader>("root");
  const { search } = useLocation();
  const uiLocale = parseUiLocale(new URLSearchParams(search).get(UI_LOCALE_PARAM)) ?? root?.uiLocale ?? DEFAULT_UI_LOCALE;
  const [themePreview, setThemePreview] = useState<ColorTheme | null>(null);

  useEffect(() => {
    document.documentElement.lang = uiLocale;
    document.documentElement.dataset.theme = themePreview ?? root?.session?.preferences.colorTheme ?? DEFAULT_COLOR_THEME;
    document.documentElement.dataset.focusVisible = String(isFocusVisible);
  }, [uiLocale, themePreview, root, isFocusVisible]);

  return (
    <div className="contents" onCopy={copyFaceEmojis}>
      <ColorThemePreviewContext.Provider value={setThemePreview}>
        <UiLocaleContext.Provider value={uiLocale}>
          <ToastProvider>
            <ConfirmProvider>{children}</ConfirmProvider>
            {!hideBackToTop ? <BackToTop /> : null}
          </ToastProvider>
        </UiLocaleContext.Provider>
      </ColorThemePreviewContext.Provider>
      <PageScrollRestoration />
    </div>
  );
}

export default function App() {
  return <Layout><Workspace /></Layout>;
}

function Workspace() {
  const { pathname } = useLocation();
  const { session, embedded, analytics } = useLoaderData<typeof loader>();
  const inFrame = useSyncExternalStore(subscribeFrame, frameSnapshot, () => embedded);
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const languagePreference = session?.preferences.uiLanguage ?? "auto";
  useEffect(() => {
    if (languagePreference !== "auto") return;
    const updateLanguage = () => { void revalidator.revalidate(); };
    window.addEventListener("languagechange", updateLanguage);
    return () => window.removeEventListener("languagechange", updateLanguage);
  }, [languagePreference, revalidator]);
  const { hideSiteHeader, hideSiteFooter } = usePageLayout();
  useEffect(() => {
    if (!inFrame) return;
    function syncLocale(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== window.parent ||
        event.data?.type !== RAKUEN_LOCALE_MESSAGE || typeof event.data.locale !== "string") return;
      const locale = parseUiLocale(event.data.locale);
      if (!locale || document.documentElement.lang === locale) return;
      const { pathname, search, hash } = window.location;
      const params = new URLSearchParams(search);
      params.set(UI_LOCALE_PARAM, locale);
      void navigate({ pathname, search: params.toString(), hash }, { replace: true, preventScrollReset: true });
    }
    window.addEventListener("message", syncLocale);
    return () => window.removeEventListener("message", syncLocale);
  }, [inFrame, navigate]);
  useEffect(() => {
    if (inFrame || !androidNotificationBridge()) return;
    void androidNotificationRequest("state", { userId: session?.id ?? 0 })
      .catch(error => console.error("Android notification account sync failed", error));
  }, [inFrame, session?.id]);
  return (
    <InboxIndicator initialUnread={session?.unread ?? 0} initialMessagesUnread={session?.messagesUnread ?? 0} enabled={!!session}>
      <SiteAnalytics config={analytics} embedded={inFrame} />
      {!inFrame ? <GameStorageBoundary /> : null}
      <NavigationProgress />
      {!inFrame && !hideSiteHeader ? <SiteHeaderNav
        session={session}
        loginLink={!session ? <LoginLink /> : null}
      /> : null}
      {inFrame ? (
        <div className="[--site-header-height:0px]">
          <Outlet />
        </div>
      ) : <Outlet />}
      {!inFrame && !hideSiteFooter ? <SharedSection name="footer" inputs={/^\/discussions(?:\/|$)/.test(pathname)}><SiteFooter /></SharedSection> : null}
    </InboxIndicator>
  );
}

export function ErrorBoundary() {
  return <Layout><ErrorMessage /></Layout>;
}

function ErrorMessage() {
  const t = useMessages();
  const error = useRouteError();
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <h1 className="text-2xl font-bold">
        {t(missing ? "core.notFound.title" : "core.pageError.title")}
      </h1>
      <p className="my-4">
        {t(missing ? "core.notFound.description" : "core.pageError.retry")}
      </p>
      <Link to="/">{t("core.home.back")}</Link>
    </main>
  );
}
