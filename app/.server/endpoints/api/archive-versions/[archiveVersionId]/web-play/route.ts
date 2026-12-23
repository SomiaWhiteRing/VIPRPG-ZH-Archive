import {
  getWebPlayArchive,
  parseArchiveVersionId,
} from "@/app/.server/db/archive-downloads";
import { loadNetplayArchiveConfig } from "@/app/.server/db/netplay-spaces";
import type { AppRuntime } from "@/app/.server/runtime";
import { readWebPlayMetadata, readWebPlayNetplay } from "@/app/.server/resources/web-play";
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
    const fields = options.get("fields");
    const netplayOnly = fields === "netplayEndpoint" || fields === "netplay";
    const record = await getWebPlayArchive(runtime, { archiveId: archiveVersionId, netplayOnly });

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

    if (netplayOnly) {
      if (!record.netplayCapable) return json({ ok: true });
      const config = await loadNetplayArchiveConfig(runtime, record.manifestSha256, record.configJson);
      const external = options.get("netplayExternal") === "1";
      return json({ ok: true, ...await readWebPlayNetplay(runtime, record, config, external, fields === "netplay") });
    }

    return json(await readWebPlayMetadata(runtime, record, options.get("installation") === "revision"));
  } catch (error) {
    return jsonError("Web Play metadata failed", error);
  }
}
