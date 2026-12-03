import {
  getArchiveNetplayEndpoint,
  getPublishedArchiveDownloadRecord,
  parseArchiveVersionId,
} from "@/app/.server/db/archive-downloads";
import { getWorkNetplayBindings, loadNetplayArchiveConfig } from "@/app/.server/db/netplay-spaces";
import type { AppRuntime } from "@/app/.server/runtime";
import { readWebPlayMetadata } from "@/app/.server/resources/web-play";
import { json, jsonError } from "@/lib/http";

type RouteContext = {
  params: {
    archiveVersionId: string;
  };
};

export async function GET(
  runtime: AppRuntime,
  request: Request,
  context: RouteContext,
) {
  try {
    const { archiveVersionId: rawArchiveVersionId } = await context.params;
    const archiveVersionId = parseArchiveVersionId(rawArchiveVersionId);
    const options = new URL(request.url).searchParams;
    const endpointOnly = options.get("fields") === "netplayEndpoint";
    const record = await getPublishedArchiveDownloadRecord(runtime, archiveVersionId);

    if (!record) {
      return json(
        {
          ok: false,
          error: "Archive version not found",
          messageKey: "play.install.error.archiveUnavailable",
        },
        { status: 404 },
      );
    }

    if (endpointOnly) {
      if (!record.netplayCapable) return json({ ok: true });
      const config = await loadNetplayArchiveConfig(runtime, record.manifestSha256);
      const external = options.get("netplayExternal") === "1";
      if (config?.defaultNetplaySlot) {
        const binding = (await getWorkNetplayBindings(runtime, record.workId))
          .find(space => space.slot_key === config.defaultNetplaySlot);
        if (!binding) return json({ ok: true });
        const netplayEndpoint = await getArchiveNetplayEndpoint(runtime, {
          ...record, netplaySpaceId: binding.id, netplayExternalEndpoint: binding.external_endpoint,
        }, external, undefined, binding.slot_key);
        return json({ ok: true, netplayEndpoint });
      }
      return json({ ok: true, netplayEndpoint: await getArchiveNetplayEndpoint(runtime, record, external) });
    }

    return json(await readWebPlayMetadata(runtime, record, options.get("installation") === "revision"));
  } catch (error) {
    return jsonError("Web Play metadata failed", error);
  }
}
