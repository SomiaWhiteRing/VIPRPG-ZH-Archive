import { useSyncExternalStore } from "react";
import { useRouteLoaderData } from "react-router";
import type { loader as rootLoader } from "@/app/root";
import { formatElapsedTimestamp, formatExactTimestamp, formatRelativeTimestamp, parseTimestamp } from "@/lib/format";
import { cn } from "@/lib/ui/cn";
import { useUiLocale } from "@/lib/i18n/react";

const listeners = new Set<() => void>();
let now: number | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const notify of listeners) notify();
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const getSnapshot = () => now;

export function Timestamp({ value, className, format = "relative", liveOnly = false }: {
  value: string;
  className?: string;
  format?: "relative" | "duration";
  liveOnly?: boolean;
}) {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const serverTime = liveOnly ? null : root?.serverTime ?? null;
  const locale = useUiLocale();
  // SSR and hydration share the serialized time before the live clock takes over.
  const currentTime = useSyncExternalStore(subscribe, getSnapshot, () => serverTime) ?? serverTime;
  const date = parseTimestamp(value);
  const exact = formatExactTimestamp(value);
  return (
    <time
      className={cn("font-mono text-xs tabular-nums", className)}
      dateTime={Number.isNaN(date.getTime()) ? undefined : date.toISOString()}
      title={exact}
    >
      {currentTime === null ? (format === "relative" ? exact : null) : format === "duration"
        ? formatElapsedTimestamp(value, currentTime, locale)
        : formatRelativeTimestamp(value, currentTime, locale)}
    </time>
  );
}
