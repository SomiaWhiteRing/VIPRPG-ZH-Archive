import { useMessages } from "@/lib/i18n/react";
import { cn } from "@/lib/ui/cn";
import { SmoothAnchorLink } from "./anchor-navigation";

export type SectionLink = {
  href: string;
  reloadDocument?: boolean;
  label: string;
  active?: boolean;
  count?: number;
};

export function SectionNavigation({
  items,
  className,
  ariaLabel,
  wrap = false,
}: {
  items: SectionLink[];
  className?: string;
  ariaLabel?: string;
  wrap?: boolean;
}) {
  const t = useMessages();
  return (
    <nav
      aria-label={ariaLabel ?? t("core.ui.sections")}
      className={cn("mt-4 overflow-x-auto border-b border-border", className)}
    >
      <ul className={cn(
        "m-0 list-none gap-0.5 p-0",
        wrap ? "grid grid-cols-3 sm:flex sm:flex-wrap" : "flex min-w-max",
      )}>
        {items.map((item) => (
          <li key={`${item.href}-${item.label}`}>
            <SmoothAnchorLink
              aria-current={
                item.active
                  ? item.href.startsWith("#")
                    ? "location"
                    : "page"
                  : undefined
              }
              className={cn(
                "inline-flex min-h-10.5 items-center gap-1.5 border-b-2 border-transparent px-3.25 text-sm whitespace-nowrap text-muted hover:border-border hover:text-foreground",
                wrap && "max-sm:w-full max-sm:flex-wrap max-sm:justify-center max-sm:gap-y-0 max-sm:whitespace-normal max-sm:px-1",
                item.active && "border-primary font-semibold text-secondary",
              )}
              to={item.href}
              reloadDocument={item.reloadDocument}
            >
              {item.label}
              {item.count !== undefined ? (
                <span className="relative top-px font-mono text-xs text-muted">
                  {item.count}
                </span>
              ) : null}
            </SmoothAnchorLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
