import type { ComponentProps } from "react";
import { cn } from "@/lib/ui/cn";

const tones = {
  error: "border-destructive-border bg-destructive-surface text-red-900 dark:text-destructive",
  success: "border-success-border bg-success-surface text-emerald-900 dark:text-success",
  warning: "border-warning-border bg-warning-surface text-amber-900 dark:text-warning",
};

export function Notice({
  tone = "error",
  className,
  role,
  ...props
}: ComponentProps<"p"> & { tone?: keyof typeof tones }) {
  return (
    <p
      className={cn("min-w-0 wrap-anywhere rounded-md border p-3 text-sm", tones[tone], className)}
      role={role ?? (tone === "error" ? "alert" : "status")}
      {...props}
    />
  );
}
