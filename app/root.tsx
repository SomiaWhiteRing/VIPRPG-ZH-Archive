import { DocumentFragmentContext } from "./components/document-fragment";
import { useContext } from "react";
import { pageMetaDescriptors } from "@/lib/ui/page-metadata";
import { copyFaceEmojis } from "@/app/components/emojis/client";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useIsSSR } from "react-aria/SSRProvider";
import { useFocusVisible } from "react-aria/useFocusVisible";
import { useEffect, useState, useSyncExternalStore } from "react";
import { androidNotificationBridge, androidNotificationRequest } from "@/lib/browser/android-notifications";
import { DEFAULT_COLOR_THEME, type ColorTheme } from "@/lib/account-preferences";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  useLoaderData,
  useLocation,
  useNavigate,
  useRevalidator,
  useRouteError,
  useRouteLoaderData,
} from "react-router";
import { getCurrentUser } from "./.server/auth/current-user";
import { countUnreadInboxItemsForUser } from "./.server/db/inbox";
import { countUnreadDirectMessages } from "./.server/db/messages";
import { listHiddenPostAuthorIds } from "./.server/db/user-blocks";
import { InboxIndicator } from "./components/inbox-indicator";
import { runtimeContext } from "./.server/router-context";
import { getSiteAnalyticsConfig } from "./.server/analytics";
import { SiteAnalytics } from "./components/site-analytics";
import { SiteFooter } from "./components/site-footer";
import { SiteHeaderNav } from "./components/site-header-nav";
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
export { shouldRevalidateRoot as shouldRevalidate } from "@/lib/ui/route-revalidation";

const subscribeFrame = () => () => {};
const frameSnapshot = () => window.self !== window.top;

export const meta: MetaFunction<typeof loader> = ({ error, loaderData, location }) =>
  pageMetaDescriptors(undefined, error,
    parseUiLocale(new URLSearchParams(location.search).get(UI_LOCALE_PARAM)) ?? loaderData?.uiLocale ?? DEFAULT_UI_LOCALE);

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await getCurrentUser(runtime);
  const [unread, messagesUnread, hiddenPostAuthorIds] = user ? await Promise.all([
    countUnreadInboxItemsForUser(runtime, user),
    countUnreadDirectMessages(runtime, user.id),
    listHiddenPostAuthorIds(runtime, user.id),
  ]) : [0, 0, []];
  const analytics = getSiteAnalyticsConfig(runtime);
  return {
    uiLocale: runtime.uiLocale,
    serverTime: runtime.publicDocumentVersion ? undefined : Date.now(),
    publicDocument: !!runtime.publicDocumentVersion,
    embedded: args.request.headers.get("Sec-Fetch-Dest") === "iframe",
    analytics: analytics && runtime.publicDocumentVersion
      ? { ...analytics, context: { edge_country: "unknown", edge_region: "unknown", network_asn: "unknown" } } : analytics,
    session: user
      ? {
          id: user.id,
          displayName: user.displayName,
          avatarBlobSha256: user.avatarBlobSha256,
          unread,
          messagesUnread,
          permissionKeys: user.permissionKeys,
          isBootstrapAdmin: user.isBootstrapAdmin,
          preferences: user.preferences,
          hiddenPostAuthorIds,
        }
      : null,
  };
}

export function Layout({ children }: { children: React.ReactNode }) {
  const documentMode = useContext(DocumentFragmentContext);
  const isSSR = useIsSSR();
  const { hideBackToTop } = usePageLayout();
  const { isFocusVisible } = useFocusVisible();
  const root = useRouteLoaderData<typeof loader>("root");
  const { search } = useLocation();
  const uiLocale = parseUiLocale(new URLSearchParams(search).get(UI_LOCALE_PARAM)) ?? root?.uiLocale ?? DEFAULT_UI_LOCALE;
  const [themePreview, setThemePreview] = useState<ColorTheme | null>(null);

  // Immersive Translate and other extensions can add document-root attributes
  // before hydration. Tolerate those attributes without suppressing diagnostics
  // inside the application tree.
  return (
    <html
      lang={uiLocale}
      data-focus-visible={isSSR ? undefined : isFocusVisible}
      data-theme={themePreview ?? root?.session?.preferences.colorTheme ?? DEFAULT_COLOR_THEME}
      suppressHydrationWarning
    >
      <head>
        <meta charSet="utf-8" />
        {root?.publicDocument && root.analytics ? <meta name="viprpg-edge-context" content="" suppressHydrationWarning /> : null}
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        <link
          rel="stylesheet"
          href="/assets/fonts/site-fonts-5af26311f0c39afc.css"
        />
        <link rel="icon" href="/icon/windI.png" />
      </head>
      <body
        onCopy={copyFaceEmojis}
        className="min-h-screen bg-background font-sans text-foreground antialiased"
        suppressHydrationWarning
      >
        <ColorThemePreviewContext.Provider value={setThemePreview}>
          <UiLocaleContext.Provider value={uiLocale}>
            <ToastProvider>
              <ConfirmProvider>{children}</ConfirmProvider>
              {!hideBackToTop ? <BackToTop /> : null}
            </ToastProvider>
          </UiLocaleContext.Provider>
        </ColorThemePreviewContext.Provider>
        <PageScrollRestoration />
        {documentMode && <template data-doc-part="handoff" />}
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  const documentMode = useContext(DocumentFragmentContext);
  const t = useMessages();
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
      {documentMode !== "fragment" && !inFrame && !hideSiteHeader ? <SiteHeaderNav
        session={session}
        loginLink={
          !session ? (
            <Link
              className="inline-flex min-h-8 items-center justify-center rounded-md border-2 border-white bg-linear-to-b from-rm2k-green-1 via-[#3f6c4e] to-rm2k-green-2 px-3 py-1.5 text-xs font-semibold text-white shadow-[3px_3px_0_rgb(23_33_43/30%),inset_0_0_0_2px_rgb(0_0_0/20%)] hover:brightness-110"
              to="/login"
            >
              {t("core.login")}
            </Link>
          ) : null
        }
      /> : null}
      {documentMode && <template data-doc-part="before" />}
      {inFrame ? (
        <div className="[--site-header-height:0px]">
          <Outlet />
        </div>
      ) : <Outlet />}
      {documentMode && <template data-doc-part="after" />}
      {documentMode !== "fragment" && !inFrame && !hideSiteFooter ? <SiteFooter /> : null}
    </InboxIndicator>
  );
}

export function ErrorBoundary() {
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
