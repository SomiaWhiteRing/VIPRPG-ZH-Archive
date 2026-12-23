import type { LoaderFunctionArgs } from "react-router";
import { getCurrentUser } from "./.server/auth/current-user";
import { getUnreadCounts } from "./.server/db/inbox";
import { listHiddenPostAuthorIds } from "./.server/db/user-blocks";
import { runtimeContext } from "./.server/router-context";
import { getSiteAnalyticsConfig } from "./.server/analytics";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const user = await getCurrentUser(runtime);
  const [counts, hiddenPostAuthorIds] = user ? await Promise.all([
    getUnreadCounts(runtime, user),
    listHiddenPostAuthorIds(runtime, user.id),
  ]) : [{ unread: 0, messagesUnread: 0 }, []];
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
          ...counts,
          permissionKeys: user.permissionKeys,
          isBootstrapAdmin: user.isBootstrapAdmin,
          preferences: user.preferences,
          hiddenPostAuthorIds,
        }
      : null,
  };
}
