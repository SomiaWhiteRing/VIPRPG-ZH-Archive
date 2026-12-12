import { parsePageId, throwNotFound } from "@/app/.server/http/page-response";
import { loadUploadSuggestions } from "@/app/.server/upload-suggestions";
import { getWorkRelationEditorCapabilities } from "@/app/.server/db/relations";
import { requireAnyPagePermission } from "@/app/.server/auth/authorize";
import { listPublicWorkMaintainers } from "@/app/.server/db/work-maintainers";
import { getWorkForAdminEdit } from "@/app/.server/db/game-library";
import { getCurrentWorkNetplaySlots, getWorkNetplayBindings, getWorkNetplaySpaceId, listNetplaySpaces } from "@/app/.server/db/netplay-spaces";
import { pickPageFields } from "@/app/.server/page-data";
import { routeInput } from "@/app/.server/route-input";
import { runtimeContext } from "@/app/.server/router-context";
import { hasPermission } from "@/lib/authz/permissions";
import { type LoaderFunctionArgs } from "react-router";

export async function loader(args: LoaderFunctionArgs) {
  const runtime = args.context.get(runtimeContext);
  const { params } = routeInput(args);

  const workId = parsePageId((await params).workId);
  const adminUser = await requireAnyPagePermission(
    runtime,
    `/admin/works/${workId}`,
    ["work.metadata.update_any", "work.distribution.update_any"],
  );
  const [work, suggestions] = await Promise.all([
    getWorkForAdminEdit(runtime, workId),
    loadUploadSuggestions(runtime, "admin"),
  ]);
  if (!work) throwNotFound();
  const canUpdateStatus = hasPermission(adminUser, "work.status.update_any");
  if (work.status === "deleted" && !canUpdateStatus) throwNotFound();
  const maintainers = hasPermission(adminUser, "work.maintainer.manage_any")
    ? await listPublicWorkMaintainers(runtime, workId)
    : [];
  const relationCapabilities = await getWorkRelationEditorCapabilities(runtime, workId, adminUser);
  const slots = hasPermission(adminUser, "work.distribution.update_any") && work.status !== "deleted"
    ? await getCurrentWorkNetplaySlots(runtime, workId) : null;
  const netplay = slots
    ? {
      slots: slots.length ? slots.map(slot => ({ ...slot, name: `slot.${slot.key}` })) : [{ key: "", label: "", name: "space_id" }],
      selected: Object.fromEntries(slots.length
        ? (await getWorkNetplayBindings(runtime, workId)).map(binding => [binding.slot_key, binding.id])
        : [["", await getWorkNetplaySpaceId(runtime, workId)]]),
      spaces: (await listNetplaySpaces(runtime)).map(({ id, name }) => ({ id, name })),
    }
    : null;

  return {
    workId,
    adminUser: pickPageFields(adminUser, ["id", "displayName", "status", "permissionKeys"]),
    work,
    suggestions,
    canUpdateStatus,
    maintainers,
    relationCapabilities,
    netplay,
    locale: runtime.uiLocale,
  };
}
