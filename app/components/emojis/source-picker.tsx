import { namePair, preferredName } from "@/lib/i18n/content-names";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Flame,
  Folder,
  Search,
} from "lucide-react";
import * as Popover from "@/app/components/ui/popover";
import { Button } from "@/app/components/ui/button";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";
import { Input } from "@/app/components/ui/input";
import { TreeIndent } from "@/app/components/ui/tree-layout";
import type { EmojiCategory, EmojiCharacter } from "@/lib/face-emojis";
import { cn } from "@/lib/ui/cn";
import { emojiRequest } from "./client";

type CharacterPage = { items: EmojiCharacter[]; more: boolean };
type Branch = CharacterPage & { loading?: boolean; error?: string };

export function EmojiSourcePicker({
  character,
  label,
  hot,
  onSelect,
  onHot,
  mode = "emojis",
  sourceEndpoint,
  disabled = false,
  id,
}: {
  character?: EmojiCharacter;
  label: string;
  hot?: boolean;
  onSelect: (character: EmojiCharacter) => void;
  onHot?: () => void;
  mode?: "emojis" | "showcase";
  sourceEndpoint?: string;
  disabled?: boolean;
  id?: string;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const endpoint = sourceEndpoint ??
    (mode === "showcase" ? "/api/account/showcase" : "/api/emojis");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchQuery = query.trim();
  const [composing, setComposing] = useState(false);
  const [categories, setCategories] = useState<EmojiCategory[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [branches, setBranches] = useState<Record<string, Branch>>({});
  const pending = useRef(new Set<string>());
  const tree = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const scrollTop = useRef(0);
  const [offset, setOffset] = useState(0);
  const [results, setResults] = useState<CharacterPage & { query: string }>({
    query: "",
    items: [],
    more: false,
  });
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open || categories) return;
    const controller = new AbortController();
    void emojiRequest<{ items: EmojiCategory[] }>(
      `${endpoint}?op=categories`,
      undefined,
      controller.signal,
    )
      .then((page) => {
        setCategories(page.items);
        setError("");
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(String(error));
      });
    return () => controller.abort();
  }, [open, categories, retry, endpoint]);
  useEffect(() => {
    if (!open || !searchQuery || composing) return;
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      void emojiRequest<CharacterPage>(
        `${endpoint}?op=characters&q=${encodeURIComponent(searchQuery)}&offset=${offset}`,
        undefined,
        controller.signal,
      )
        .then((page) => {
          if (controller.signal.aborted) return;
          setResults((current) => ({
            ...page,
            query: searchQuery,
            items:
              offset && current.query === searchQuery
                ? [
                    ...new Map(
                      [...current.items, ...page.items].map((item) => [
                        item.id,
                        item,
                      ]),
                    ).values(),
                  ]
                : page.items,
          }));
          setError("");
        })
        .catch((error) => {
          if (!controller.signal.aborted) setError(String(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchQuery, composing, offset, retry, endpoint]);

  function changeQuery(value: string) {
    setQuery(value);
    if (value.trim() === searchQuery) return;
    setOffset(0);
    setSearching(Boolean(value.trim()));
    setError("");
  }

  // Pagination buttons can disappear or become disabled inside a focus-trapped dialog.
  function focusTree() {
    tree.current?.focus({ preventScroll: true });
  }

  async function loadBranch(id: string, append = false) {
    if (pending.current.has(id)) return;
    pending.current.add(id);
    setBranches((current) => ({
      ...current,
      [id]: {
        ...(current[id] ?? { items: [], more: false }),
        loading: true,
        error: undefined,
      },
    }));
    try {
      const page = await emojiRequest<CharacterPage>(
        `${endpoint}?op=characters&categoryId=${encodeURIComponent(id)}&offset=${append ? (branches[id]?.items.length ?? 0) : 0}`,
      );
      setBranches((current) => ({
        ...current,
        [id]: {
          ...page,
          items: append
            ? [...(current[id]?.items ?? []), ...page.items]
            : page.items,
        },
      }));
    } catch (error) {
      setBranches((current) => ({
        ...current,
        [id]: { ...current[id], loading: false, error: String(error) },
      }));
    } finally {
      pending.current.delete(id);
    }
  }
  function choose(item: EmojiCharacter) {
    onSelect(item);
    setOpen(false);
    setQuery("");
    setOffset(0);
    setSearching(false);
  }
  const rowClass =
    "h-auto w-full min-w-0 justify-start gap-2 whitespace-normal rounded-sm px-2 py-2 text-left font-normal";
  function characterRow(item: EmojiCharacter, depth = 0, context = "") {
    const { primary, secondary } = namePair(locale, item.name, item.originalName);
    return (
      <TreeIndent key={`${context}:${item.id}`} depth={depth} step="0.875rem">
        <Button
          type="button"
          role="treeitem"
          aria-level={depth + 1}
          aria-selected={character?.id === item.id}
          variant="ghost"
          className={cn(
            rowClass,
            character?.id === item.id && "text-primary bg-primary/5",
          )}
          onClick={() => choose(item)}
        >
          <CharacterPortrait
            className="size-9 rounded-none text-sm"
            displayName={primary}
            portrait={item.defaultPortrait}
            size={36}
            toneKey={item.id}
          />
          <span className="min-w-0 flex-1 wrap-anywhere">
            {primary}
            {secondary ? (
              <span className="block text-xs text-muted">
                {secondary}
              </span>
            ) : null}
          </span>
          {character?.id === item.id ? <Check aria-hidden /> : null}
        </Button>
      </TreeIndent>
    );
  }
  function categoryRows(category: EmojiCategory, depth = 0): ReactNode {
    const isOpen = expanded.has(category.id),
      branch = branches[category.id];
    const children =
      categories?.filter((item) => item.parentId === category.id) ?? [];
    return (
      <div key={category.id}>
        <TreeIndent depth={depth} step="0.875rem">
          <Button
            type="button"
            role="treeitem"
            aria-level={depth + 1}
            aria-expanded={isOpen}
            variant="ghost"
            className={rowClass}
            onClick={() => {
              setExpanded((current) => {
                const next = new Set(current);
                if (isOpen) next.delete(category.id);
                else next.add(category.id);
                return next;
              });
              if (!isOpen && !branch) void loadBranch(category.id);
            }}
          >
            <ChevronRight aria-hidden className={cn(isOpen && "rotate-90")} />
            <Folder aria-hidden className="text-muted" />
            <span className="min-w-0 flex-1 wrap-anywhere">{preferredName(locale, category.label, category.originalName ?? null)}</span>
          </Button>
        </TreeIndent>
        {isOpen ? (
          <div role="group">
            {[
              ...children.map((item) => ({
                key: item.id,
                order: item.sortOrder,
                element: categoryRows(item, depth + 1),
              })),
              ...(branch?.items ?? []).map((item) => ({
                key: `character:${item.id}`,
                order: item.sortOrder ?? item.id,
                element: characterRow(item, depth + 1, category.id),
              })),
            ]
              .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
              .map((item) => item.element)}
            {branch?.loading ? (
              <p className="px-6 py-2 text-xs text-muted" role="status">
                {t("admin.portraits.loading")}
              </p>
            ) : null}
            {branch?.error || branch?.more ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={branch.loading}
                className="ml-6"
                onClick={() => {
                  focusTree();
                  void loadBranch(category.id, branch.items.length > 0);
                }}
              >
                {branch.error ? t("emoji.source.retry") : t("emoji.source.moreCharacters")}
              </Button>
            ) : null}
            {branch &&
            !branch.loading &&
            !branch.error &&
            !branch.items.length &&
            !children.length ? (
              <p className="px-6 py-2 text-xs text-muted">
                {mode === "showcase" ? t("emoji.source.empty") : t("upload.portrait.empty")}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          ref={trigger}
          type="button"
          id={id}
          disabled={disabled}
          variant="outline"
          className="w-full justify-between font-normal"
          aria-label={onHot ? t("emoji.source.chooseOrPopular") : t("sea.avatar.character")}
        >
          {hot ? (
            <Flame aria-hidden className="text-muted" />
          ) : (
            <Folder aria-hidden className="text-muted" />
          )}
          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          <ChevronDown aria-hidden />
        </Button>
      </Popover.Trigger>
      <Popover.Portal anchorRef={trigger}>
        <Popover.Content
          align="start"
          sideOffset={4}
          onOpenAutoFocus={() => {
            if (tree.current) tree.current.scrollTop = scrollTop.current;
          }}
          className="z-[75] flex max-h-[var(--radix-popover-content-available-height)] w-96 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-md border border-border bg-raised p-2 text-foreground shadow-surface"
        >
          <div className="relative mb-2 shrink-0">
            <Search
              aria-hidden
              className="absolute left-3 top-3 size-4 text-muted"
            />
            <Input
              aria-label={t("emoji.source.search")}
              placeholder={t("emoji.source.placeholder")}
              enterKeyHint="search"
              className="pl-9"
              value={query}
              maxLength={100}
              onChange={(event) => changeQuery(event.target.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(event) => {
                setComposing(false);
                changeQuery(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  tree.current
                    ?.querySelector<HTMLButtonElement>('[role="treeitem"]')
                    ?.focus();
                }
              }}
            />
          </div>
          <div
            ref={tree}
            role="tree"
            tabIndex={-1}
            aria-label={t("admin.characterIndex.title")}
            className="emoji-scroll-viewport min-h-0 max-h-[min(24rem,50dvh)] shrink overflow-y-auto overscroll-contain"
            onScroll={(event) => {
              scrollTop.current = event.currentTarget.scrollTop;
            }}
            onKeyDown={(event) => {
              const rows = Array.from(
                tree.current?.querySelectorAll<HTMLButtonElement>(
                  '[role="treeitem"]',
                ) ?? [],
              );
              const index = rows.indexOf(event.target as HTMLButtonElement);
              if (index < 0) return;
              let next = index;
              if (event.key === "ArrowDown")
                next = Math.min(rows.length - 1, index + 1);
              else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = rows.length - 1;
              else if (
                (event.key === "ArrowRight" &&
                  rows[index].getAttribute("aria-expanded") === "false") ||
                (event.key === "ArrowLeft" &&
                  rows[index].getAttribute("aria-expanded") === "true")
              ) {
                event.preventDefault();
                rows[index].click();
                return;
              } else return;
              event.preventDefault();
              rows[next]?.focus();
            }}
          >
            {onHot ? (
              <>
                <Button
                  type="button"
                  role="treeitem"
                  aria-level={1}
                  aria-selected={hot}
                  variant="ghost"
                  className={cn(
                    rowClass,
                    "mb-1",
                    hot && "text-primary bg-primary/5",
                  )}
                  onClick={() => {
                    onHot();
                    setOpen(false);
                    setQuery("");
                    setOffset(0);
                    setSearching(false);
                  }}
                >
                  <Flame aria-hidden />
                  <span className="flex-1">{t("emoji.source.popular")}</span>
                  {hot ? <Check aria-hidden /> : null}
                </Button>
                <div className="mb-1 border-t border-border" />
              </>
            ) : null}
            {searchQuery ? (
              results.query === searchQuery ? (
                results.items.map((item) => characterRow(item))
              ) : null
            ) : (
              <>
                {categories
                  ?.filter((category) => category.parentId === null)
                  .map((category) => categoryRows(category))}
                {categories
                  ? categoryRows({
                      id: "",
                      parentId: null,
                      label: t("character.uncategorized"),
                      sortOrder: 0,
                    })
                  : null}
              </>
            )}
          </div>
          {(!searchQuery && !categories && !error) ||
          (searchQuery && (searching || results.query !== searchQuery) && !error) ? (
            <p role="status" className="p-2 text-sm text-muted">
              {t("admin.portraits.loading")}
            </p>
          ) : null}
          {searchQuery &&
          results.query === searchQuery &&
          !searching &&
          !results.items.length ? (
            <p role="status" className="p-2 text-sm text-muted">
              {t("emoji.source.noMatches")}
            </p>
          ) : null}
          {searchQuery && results.query === searchQuery && results.more ? (
            <Button
              type="button"
              variant="ghost"
              disabled={searching}
              onClick={() => {
                focusTree();
                setOffset(results.items.length);
              }}
            >
              {t("emoji.source.moreResults")}
            </Button>
          ) : null}
          {error ? (
            <div role="alert" className="p-2 text-sm">
              {error}
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  focusTree();
                  setRetry((current) => current + 1);
                }}
              >
                {t("core.action.retry")}
              </Button>
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
