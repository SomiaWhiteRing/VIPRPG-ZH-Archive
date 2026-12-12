import { useEffect } from "react";
import { useFocusVisible } from "react-aria/useFocusVisible";
import { LoginLink, SiteHeaderNav } from "@/app/components/site-header-nav";
import { BackToTop } from "@/app/components/back-to-top";
import { SiteFooter } from "@/app/components/site-footer";
import { SiteAnalytics } from "@/app/components/site-analytics";
import { GameStorageBoundary } from "@/app/components/game-storage-boundary";
import { androidNotificationBridge, androidNotificationRequest } from "@/lib/browser/android-notifications";
import type { SiteAnalyticsConfig } from "@/lib/analytics";
import { Island, type DocumentLocation } from "./island";

export const applicationClassName = "contents";
export const documentBodyClassName = "min-h-screen bg-background font-sans text-foreground antialiased";

export function Header(props: DocumentLocation) {
  const { isFocusVisible } = useFocusVisible();
  useEffect(() => {
    document.documentElement.dataset.focusVisible = String(isFocusVisible);
  }, [isFocusVisible]);
  useEffect(() => {
    if (androidNotificationBridge()) void androidNotificationRequest("state", { userId: 0 })
      .catch(error => console.error("Android notification account sync failed", error));
    const refresh = () => window.location.reload();
    window.addEventListener("languagechange", refresh);
    return () => window.removeEventListener("languagechange", refresh);
  }, []);
  return <Island {...props}>
    <SiteHeaderNav session={null} loginLink={<LoginLink />} />
    <GameStorageBoundary />
    <Analytics />
  </Island>;
}

function Analytics() {
  const content = typeof document !== "undefined" && document.querySelector<HTMLMetaElement>('meta[name="viprpg-analytics"]')?.content;
  const config: SiteAnalyticsConfig | null = content ? JSON.parse(content) : null;
  return <SiteAnalytics config={config} embedded={false} />;
}

export function Footer(props: DocumentLocation) {
  return <Island {...props}><SiteFooter /><BackToTop /></Island>;
}
