import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import * as Popover from "@/app/components/ui/popover";
import type {
  CharacterBrowseNode,
  CharacterCategory,
} from "@/lib/character-index";
import {
  buildCharacterBrowseTree,
  characterNodeDescendants,
  characterNodePath,
} from "@/lib/character-index";
import { cn } from "@/lib/ui/cn";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { Check, ChevronDown, ChevronRight, Folder } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useRef, useState } from "react";

export function CategoryPicker({
  id,
  categories,
  categoryId = null,
  mode,
  value,
  disabled,
  onValueChange,
  counts,
  emptyLabel,
  triggerClassName,
  showHeader = true,
}: {
  id: string;
  categories: CharacterCategory[];
  categoryId?: string | null;
  mode: "parent" | "membership";
  value: string | null;
  disabled: boolean;
  onValueChange: (value: string | null) => void;
  counts?: ReadonlyMap<string, number>;
  emptyLabel?: string;
  triggerClassName?: string;
  showHeader?: boolean;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const viewport = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const browsingContext = useRef<string | null>(null);
  const fieldLabel = t(`character.categoryPicker.${mode}`);
  const available = useMemo(() => {
    const excluded =
      mode === "parent" && categoryId
        ? characterNodeDescendants(categories, categoryId)
        : new Set<string>();
    return categories.filter((category) => !excluded.has(category.id));
  }, [categories, categoryId, mode]);
  const roots = useMemo(
    () =>
      buildCharacterBrowseTree(
        { categories: available, characters: [], memberships: [] },
        query.replace(/[/／]/g, " "),
        locale,
      ).roots,
    [available, query, locale],
  );
  const selectedPath = value
    ? characterNodePath(categories, value, locale)
    : mode === "parent"
      ? t("character.categoryPicker.root")
      : t("character.categoryPicker.choose");
  const searching = Boolean(query.trim());

  function changeOpen(next: boolean) {
    if (next && disabled) return;
    setOpen(next);
    if (!next) return;
    const context = JSON.stringify([mode, categoryId, value]);
    if (browsingContext.current === context) return;
    browsingContext.current = context;
    scrollTop.current = 0;
    setQuery("");
    const ancestors = new Set<string>();
    const byId = new Map(categories.map((category) => [category.id, category]));
    let current = value ? byId.get(value) : undefined;
    while (current && !ancestors.has(current.id)) {
      ancestors.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    setExpanded(ancestors);
  }

  function choose(next: string | null) {
    if (disabled || (mode === "membership" && next === null && !emptyLabel)) return;
    onValueChange(next);
    browsingContext.current = JSON.stringify([mode, categoryId, next]);
    setOpen(false);
  }

  function renderNodes(nodes: CharacterBrowseNode[]): ReactNode {
    return nodes.map((node) => {
      if (node.kind !== "category") return null;
      const hasChildren = node.children.length > 0;
      const isExpanded = searching || expanded.has(node.id);
      const selected = value === node.id;
      const count = counts?.get(node.id);
      return (
        <li key={node.id}>
          <div
            className={cn(
              "flex items-center rounded-sm",
              selected && "bg-primary/10",
            )}
          >
            {hasChildren ? (
              <Button
                type="button"
                variant="ghost"
                className="size-8 min-h-8 shrink-0 p-0"
                aria-label={t(isExpanded ? "character.collapseGroup" : "character.expandGroup", { label: node.label })}
                aria-expanded={isExpanded}
                disabled={disabled || searching}
                onClick={() =>
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (next.has(node.id)) next.delete(node.id);
                    else next.add(node.id);
                    return next;
                  })
                }
              >
                <ChevronRight
                  aria-hidden
                  className={cn(isExpanded && "rotate-90")}
                />
              </Button>
            ) : (
              <span className="w-8 shrink-0" />
            )}
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              aria-pressed={selected}
              className={cn(
                "min-w-0 flex-1 justify-start whitespace-normal px-2 py-2 text-left font-normal",
                selected && "text-primary",
              )}
              onClick={() => choose(node.id)}
            >
              <Folder aria-hidden />
              <span className="min-w-0 flex-1 wrap-anywhere">{node.label}</span>
              {count !== undefined ? <span className="text-xs text-muted tabular-nums">{count.toLocaleString(locale)}</span> : null}
              {selected ? <Check aria-hidden /> : null}
            </Button>
          </div>
          {hasChildren && isExpanded ? (
            <ul className="ml-4 border-l border-border pl-2">
              {renderNodes(node.children)}
            </ul>
          ) : null}
        </li>
      );
    });
  }

  return (
    <Popover.Root open={open && !disabled} onOpenChange={changeOpen}>
      <Popover.Trigger asChild>
        <Button
          ref={trigger}
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          className={cn("w-full min-w-0 justify-between whitespace-normal text-left font-normal", triggerClassName)}
        >
          <span className="min-w-0 wrap-anywhere" title={selectedPath}>{selectedPath}</span>
          <ChevronDown aria-hidden />
        </Button>
      </Popover.Trigger>
      <Popover.Portal anchorRef={trigger}>
        <Popover.Content
          align="start"
          sideOffset={4}
          onOpenAutoFocus={() => {
            if (viewport.current) viewport.current.scrollTop = scrollTop.current;
          }}
          aria-label={t("character.categoryPicker.chooseNamed", { field: fieldLabel })}
          className="z-50 flex max-h-[min(30rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-md border border-border bg-raised text-foreground shadow-surface"
        >
          {showHeader ? <div className="grid gap-2 border-b border-border p-3">
            <Input
              type="search"
              aria-label={t("character.categoryPicker.searchNamed", { field: fieldLabel })}
              placeholder={t("character.categoryPicker.search")}
              value={query}
              disabled={disabled}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault(); event.stopPropagation();
              }}
            />
            <p className="wrap-anywhere text-xs text-muted">
              {t("character.categoryPicker.selected", { path: selectedPath })}
            </p>
          </div> : null}
          <div
            ref={viewport}
            onScroll={(event) => {
              scrollTop.current = event.currentTarget.scrollTop;
            }}
            className="min-h-0 overflow-y-auto overscroll-contain p-2"
          >
            {mode === "parent" || emptyLabel ? (
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-pressed={value === null}
                className={cn(
                  "mb-1 w-full justify-start whitespace-normal text-left font-normal",
                  value === null && "bg-primary/10 text-primary",
                )}
                onClick={() => choose(null)}
              >
                <Folder aria-hidden />
                <span className="flex-1">{emptyLabel ?? t("character.categoryPicker.root")}</span>
                {value === null ? <Check aria-hidden /> : null}
              </Button>
            ) : null}
            <ul
              aria-label={t("character.categoryPicker.available", { field: fieldLabel })}
              className={cn((mode === "parent" || emptyLabel) && "border-t border-border pt-1")}
            >
              {renderNodes(roots)}
            </ul>
            {!roots.length ? (
              <p role="status" className="p-3 text-sm text-muted">
                {searching
                  ? t("character.categoryPicker.noMatch")
                  : t("character.categoryPicker.empty", { field: fieldLabel })}
              </p>
            ) : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
