import { IMPORT_TASK_STATUS_OPTIONS } from "@/lib/labels";

export const STATUSES = ["all", ...IMPORT_TASK_STATUS_OPTIONS.map(({ value }) => value)] as const;
