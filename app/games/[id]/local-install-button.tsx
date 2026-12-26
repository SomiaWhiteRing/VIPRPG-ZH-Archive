import { requestOk } from "@/lib/ui/api-response";

import { Rm2kButton } from "@/app/components/ui/rm2k-button";
import { useClientEnvironment } from "@/app/components/use-client-environment";
import { localRequest } from "@/lib/browser/android-local";
import { formatBytes } from "@/lib/format";
import { Download, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { useToast } from "@/app/components/ui/toast";
import { useMessages } from "@/lib/i18n/react";

type LocalTask = { archiveVersionId: number; workId?: number; status: string };
type LocalLibrary = { items: LocalTask[]; playerReady?: boolean };

function isQueued(status: string) {
  return status === "created" || status === "installing" || status === "paused";
}

function findLocalTask(items: LocalTask[], workId: number, archiveId: number) {
  // The native launcher checks for updates using the installed archive's work ID.
  let installed: LocalTask | undefined;
  for (const item of items) {
    if (item.archiveVersionId === archiveId && (item.status === "ready" || isQueued(item.status))) return item;
    if (item.workId === workId && item.status === "ready") installed = item;
  }
  return installed;
}

async function coverPreview(hash: string | null): Promise<string | undefined> {
  if (!hash) return;
  try {
    const response = await requestOk(`/api/media/blobs/${hash}`, { signal: AbortSignal.timeout(10000) });

    const image = await createImageBitmap(await response.blob());
    try {
      const scale = Math.min(1, 256 / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d"); if (!context) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.8);
    } finally { image.close(); }
  } catch { return; }
}

export function LocalInstallButton({ id, bytes, title, workId, coverBlobSha256 }: { id: number; bytes: number; title: string; workId: number; coverBlobSha256: string | null }) {
  const t = useMessages();
  const toast = useToast();
  const native = useClientEnvironment() === "android";
  const [local, setLocal] = useState<{ id: number; task?: LocalTask; playerReady?: boolean }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!native) return;
    let active = true;
    const refresh = () => {
      void localRequest<LocalLibrary>("list")
        .then(({ items, playerReady }) => {
          if (active) setLocal({ id, task: findLocalTask(items, workId, id), playerReady });
        })
        .catch(() => {
          if (active) setLocal(previous => previous?.id === id ? previous : { id });
        });
    };
    refresh();
    window.addEventListener("viprpg:local-change", refresh);
    return () => {
      active = false;
      window.removeEventListener("viprpg:local-change", refresh);
    };
  }, [native, id, workId]);

  const loading = native && local?.id !== id;
  const task = local?.task;
  const installed = task?.status === "ready";
  const queued = task && isQueued(task.status);

  async function openOrInstall() {
    setBusy(true);
    try {
      if (installed) {
        await localRequest("open", { archiveVersionId: task.archiveVersionId });
      } else if (queued) {
        await localRequest("open");
      } else {
        const coverDataUrl = await coverPreview(coverBlobSha256);
        const result = await localRequest<LocalTask>("install", { archiveVersionId: id, title, workId, coverBlobSha256, coverDataUrl });
        setLocal(previous => previous?.id === id ? { ...previous, task: result } : previous);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error : t("work.localInstall.failed"));
    } finally {
      setBusy(false);
    }
  }

  return <Rm2kButton className="min-h-12.5 w-full text-base"
    href={native ? undefined : `/play/${workId}`} reloadDocument
    disabled={busy || loading || (installed && local?.playerReady === false)}
    icon={native && !loading && !installed ? <Download aria-hidden /> : <Play aria-hidden />}
    onClick={native ? openOrInstall : undefined}>
    {!native || loading ? t("work.play") : installed ? t("play.install.startGame") : queued ? t("work.localInstall.progress") : <>{t("work.localInstall.install")} <span className="text-xs text-white">{formatBytes(bytes)}</span></>}
  </Rm2kButton>;
}
