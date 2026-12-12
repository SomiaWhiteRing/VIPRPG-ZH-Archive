import type { LoaderFunctionArgs } from "react-router";
import { getCurrentUser } from "./.server/auth/current-user";
import { countUnreadInboxItemsForUser } from "./.server/db/inbox";
import { countUnreadDirectMessages } from "./.server/db/messages";
import { listHiddenPostAuthorIds } from "./.server/db/user-blocks";
import { runtimeContext } from "./.server/router-context";
import { getSiteAnalyticsConfig } from "./.server/analytics";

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
