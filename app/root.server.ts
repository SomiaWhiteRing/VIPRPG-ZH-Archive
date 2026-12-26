import type { LoaderFunctionArgs } from "react-router";
import { getCurrentUser } from "./.server/auth/current-user";
import { getUnreadCounts } from "./.server/db/inbox";
import { runtimeContext } from "./.server/router-context";
import { getSiteAnalyticsConfig } from "./.server/analytics";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await getCurrentUser(runtime);
  const counts = user ? await getUnreadCounts(runtime, user) : null;
  const analytics = getSiteAnalyticsConfig(runtime);
  return {
    uiLocale: runtime.uiLocale,
    serverTime: runtime.publicDocumentVersion ? undefined : Date.now(),
    publicDocument: !!runtime.publicDocumentVersion,
    embedded: args.request.headers.get("Sec-Fetch-Dest") === "iframe",
    analytics: analytics && runtime.publicDocumentVersion
      ? { ...analytics, context: { edge_country: "unknown", edge_region: "unknown", network_asn: "unknown" } } : analytics,
    session: user && counts
      ? {
          id: user.id,
          displayName: user.displayName,
          avatarBlobSha256: user.avatarBlobSha256,
          unread: counts.unread,
          messagesUnread: counts.messagesUnread,
          permissionKeys: user.permissionKeys,
          isBootstrapAdmin: user.isBootstrapAdmin,
          preferences: user.preferences,
          hiddenPostAuthorIds: counts.hiddenPostAuthorIds,
        }
      : null,
  };
}
