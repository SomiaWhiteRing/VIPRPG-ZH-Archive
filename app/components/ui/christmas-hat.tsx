import { type ReactNode, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let midnightTimer: number;

function isChristmas() {
  const now = new Date();
  return now.getMonth() === 11 && (now.getDate() === 24 || now.getDate() === 25);
}

function refreshDate() {
  window.clearTimeout(midnightTimer);
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  midnightTimer = window.setTimeout(refreshDate, midnight.getTime() - now.getTime());
  listeners.forEach(notify => notify());
}

function subscribeDate(notify: () => void) {
  if (!listeners.size) {
    refreshDate();
    document.addEventListener("visibilitychange", refreshDate);
    window.addEventListener("pageshow", refreshDate);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.clearTimeout(midnightTimer);
      document.removeEventListener("visibilitychange", refreshDate);
      window.removeEventListener("pageshow", refreshDate);
    }
  };
}

export function ChristmasHat({ children, placement }: {
  children: ReactNode;
  placement: "logo" | "left" | "right";
}) {
  const christmas = useSyncExternalStore(subscribeDate, isChristmas, () => false);
  if (!christmas) return children;

  return (
    <span className="relative block h-fit w-fit shrink-0">
      {children}
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" shapeRendering="crispEdges">
        <g transform={placement === "left" ? "translate(100 0) scale(-1 1)" : undefined}>
          <g transform={placement === "logo" ? "translate(31 -21) scale(.9) rotate(12 24 40)" : "translate(39 -24) rotate(22 30 36)"}>
            <path fill="#572432" d="M0 48V32H6V20H12V12H20V4H48V10H56V20H60V32H48V26H42V32H48V48Z" />
            <path fill="#eb3345" d="M10 32V21H16V14H22V8H46V14H52V21H44V17H36V32Z" />
            <path fill="#a91b38" d="M28 32V24H34V16H39V32Z" />
            <path fill="white" d="M4 36H44V44H4ZM50 22H60V32H50Z" />
          </g>
        </g>
      </svg>
    </span>
  );
}
