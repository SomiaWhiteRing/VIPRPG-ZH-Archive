import { requirePermission } from "@/app/.server/auth/authorize";
import { getCurrentWorkNetplaySlots, saveNetplayServer, saveNetplaySpace, setWorkNetplayBindings, setWorkNetplaySpace } from "@/app/.server/db/netplay-spaces";
import { HttpError } from "@/lib/http";
import { formOrJsonError, redirectWithParams } from "@/app/.server/http/form";
import { parsePositiveId } from "@/app/.server/http/request";
import type { AppRuntime } from "@/app/.server/runtime";

export async function POST(runtime: AppRuntime, request: Request) {
  const auth = await requirePermission(runtime, request, "system.maintenance.run");
  if ("response" in auth) return auth.response;
  const destination = "/admin/netplay-spaces";
  try {
    const form = await request.formData();
    if (form.get("kind") === "server") await saveNetplayServer(runtime, form);
    else await saveNetplaySpace(runtime, form);
    return redirectWithParams(request, destination, {});
  } catch (error) {
    return formOrJsonError(request, destination, "Netplay space update failed", error, runtime.uiLocale);
  }
}

export async function bindWork(runtime: AppRuntime, request: Request, rawWorkId: string) {
  const auth = await requirePermission(runtime, request, "work.distribution.update_any");
  if ("response" in auth) return auth.response;
  const workId = parsePositiveId(rawWorkId, undefined, undefined, undefined, "relation.error.invalidWork");
  const destination = `/admin/works/${workId}`;
  try {
    const form = await request.formData();
    const slots = await getCurrentWorkNetplaySlots(runtime, workId);
    if (!slots) throw new HttpError(404, "Netplay is not available");
    const readSpace = (field: string) => {
      const space = form.get(field);
      return space === "none" ? null
        : parsePositiveId(String(space ?? ""), undefined, undefined, undefined, "admin.netplay.invalidSpaceId");
    };
    if (slots.length) {
      await setWorkNetplayBindings(runtime, workId, new Map(slots.map(slot => [slot.key, readSpace(`slot.${slot.key}`)])));
    } else {
      await setWorkNetplaySpace(runtime, workId, readSpace("space_id"));
    }
    return redirectWithParams(request, destination, {});
  } catch (error) {
    return formOrJsonError(request, destination, "Work netplay binding failed", error, runtime.uiLocale);
  }
}
