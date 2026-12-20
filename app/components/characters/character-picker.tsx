import { characterName } from "@/lib/i18n/content-names";
import { requestJson } from "@/lib/ui/api-response";
import { SearchComboBox } from "@/app/components/ui/search-combobox";
import { type CharacterNameInput, CharacterCreateDialog } from "@/app/components/characters/character-create-dialog";

import { CharacterCreditManager } from "@/app/components/characters/character-credit-manager";
import { UploadCharacterFaceSheets } from "@/app/components/characters/upload-character-face-sheets";
import { badgeVariants } from "@/app/components/ui/badge";
import { Button, buttonVariants } from "@/app/components/ui/button";
import { CharacterPortrait } from "@/app/components/ui/character-portrait";
import * as Dialog from "@/app/components/ui/dialog";
import { EmptyState } from "@/app/components/ui/empty-state";
import { FaceSheetGrid } from "@/app/components/ui/face-sheet-grid";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import { SelectField } from "@/app/components/ui/select";
import { TokenChip, TokenDragPreview } from "@/app/components/ui/token-input";
import {
  tokenDragHandleClassName,
  useTokenReorder,
} from "@/app/components/ui/use-token-reorder";
import { formatFeedbackError, UiFeedbackError } from "@/lib/i18n/feedback";
import type { SourceFaceSheetWarning } from "@/app/upload/upload-types";
import type { UiLocale } from "@/lib/i18n/locale";
import { translate } from "@/lib/i18n/core";
import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { type CharacterCreditSelection, type CharacterFaceSheet, type CharacterNameLanguage, type CharacterPortrait as CharacterPortraitValue, type CharacterRoleKey, type CharacterSelection, type CharacterSuggestion, CHARACTER_ROLE_LABELS, characterCreditLabel, characterNameKey, characterSelectionKey, isCharacterRoleKey } from "@/lib/character-names";

import { normalizeEntityName } from "@/lib/entity-name";
import type { CharacterIndexData } from "@/lib/character-index";
import { inspectCharacterFaceSheetFile } from "@/lib/ui/character-face-sheet";
import { cn } from "@/lib/ui/cn";
import { Pencil, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";


type ExistingOption = {
  kind: "existing";
  selection: Extract<CharacterSelection, { kind: "existing" }>;
  defaultPortrait: CharacterPortraitValue | null;
  rank: number;
  workCount: number;
};
type CreateOption = { kind: "create"; query: string };
type CharacterOption = ExistingOption | CreateOption;
const EMPTY_FACE_SHEET_FILES: Record<number, File[]> = {};
const EMPTY_FILES: File[] = [];
const EMPTY_WARNINGS: SourceFaceSheetWarning[] = [];
const CHARACTER_ROLES = Object.keys(CHARACTER_ROLE_LABELS).filter(isCharacterRoleKey);
const CHARACTER_ROLE_ORDER = new Map(
  CHARACTER_ROLES.map((value, index) => [value, index]),
);

export function CharacterPicker({
  disabled = false,
  id,
  name,
  onChange,
  onFaceSheetFilesChange,
  onFaceSheetFilesRemove,
  faceSheetFiles = EMPTY_FACE_SHEET_FILES,
  sourceFaceSheetFiles = EMPTY_FILES,
  sourceFaceSheetWarnings = EMPTY_WARNINGS,
  sourceFaceSheetsLoading = false,
  characterIndex,
  suggestions,
  values,
}: {
  disabled?: boolean;
  id: string;
  name?: string;
  onChange: (
    values: CharacterCreditSelection[],
    reorderedIndices?: number[],
  ) => void;
  onFaceSheetFilesChange?: (index: number, files: File[]) => void;
  onFaceSheetFilesRemove?: (index: number) => void;
  faceSheetFiles?: Record<number, File[]>;
  sourceFaceSheetFiles?: File[];
  sourceFaceSheetWarnings?: SourceFaceSheetWarning[];
  sourceFaceSheetsLoading?: boolean;
  characterIndex: Pick<CharacterIndexData, "categories" | "memberships">;
  suggestions: CharacterSuggestion[];
  values: CharacterCreditSelection[];
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createQuery, setCreateQuery] = useState("");
  const [portraitIndex, setPortraitIndex] = useState<number | null>(null);
  const [aliasEdit, setAliasEdit] = useState<{
    index: number;
    value: string;
    roleKey: CharacterRoleKey;
  } | null>(null);
  const changeValues = useCallback((next: CharacterCreditSelection[], reorderedIndices?: number[]) => {
    const order = next.map((_, index) => index).sort((a, b) =>
      CHARACTER_ROLE_ORDER.get(next[a].roleKey)! - CHARACTER_ROLE_ORDER.get(next[b].roleKey)!,
    );
    if (order.every((index, position) => index === position)) {
      onChange(next, reorderedIndices);
      return next;
    }
    // Keep uploads and open editors attached to their credit after grouping by role.
    const sorted = order.map((index) => next[index]);
    setPortraitIndex((current) => current === null ? null : order.indexOf(current));
    setAliasEdit((current) => current === null ? null : { ...current, index: order.indexOf(current.index) });
    onChange(sorted, order.map((index) => reorderedIndices?.[index] ?? index));
    return sorted;
  }, [onChange]);
  const createReturnFocusRef = useRef<HTMLElement | null>(null);
  const createRoleRef = useRef<CharacterRoleKey>("main");
  const portraitReturnFocusRef = useRef<HTMLElement | null>(null);
  const loadedSheets = useRef(new Map<number, CharacterFaceSheet[]>());
  const [sheetResults, setSheetResults] = useState<Record<number, CharacterFaceSheet[]>>({});
  const [sheetErrors, setSheetErrors] = useState<Record<number, string>>({});
  const wantedSheetIds = [...new Set(values.flatMap((credit, index) =>
    credit.selection.kind === "existing" && (credit.portrait || index === portraitIndex)
      ? [credit.selection.characterId] : [],
  ))].sort((a, b) => a - b).join(",");
  useEffect(() => {
    const controller = new AbortController();
    for (const id of wantedSheetIds.split(",").filter(Boolean).map(Number)) {
      if (loadedSheets.current.has(id)) continue;
      void requestJson<{ sheets?: CharacterFaceSheet[] }>(`/api/characters/${id}/face-sheets`, { signal: controller.signal }, t("upload.portrait.readFailed"))
        .then((result) => {
          if (!result.sheets) throw new UiFeedbackError("upload.portrait.readRetry");
          if (controller.signal.aborted) return;
          loadedSheets.current.set(id, result.sheets);
          setSheetResults((current) => ({ ...current, [id]: result.sheets! }));
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setSheetErrors((current) => ({
            ...current, [id]: formatFeedbackError(error, locale, t("upload.portrait.readFailed")),
          }));
        });
    }
    return () => controller.abort();
  }, [wantedSheetIds, portraitIndex, locale, t]);
  const aliasReturnFocusRef = useRef<HTMLElement | null>(null);
  const suggestionsById = useMemo(
    () => new Map(suggestions.map((suggestion) => {
      const publicSheets = sheetResults[suggestion.id];
      if (!publicSheets) return [suggestion.id, suggestion];
      const sheets = new Map(suggestion.faceSheets.map((sheet) => [sheet.blobSha256, sheet]));
      for (const sheet of publicSheets) sheets.set(sheet.blobSha256, sheet);
      return [suggestion.id, { ...suggestion, faceSheets: [...sheets.values()] }];
    })),
    [suggestions, sheetResults],
  );
  const options = useMemo<CharacterOption[]>(() => {
    const queryKey = characterNameKey(query);
    if (!queryKey) return [];
    const matches = suggestions
      .map((suggestion) => optionForSuggestion(suggestion, queryKey))
      .filter((option): option is ExistingOption => Boolean(option))
      .sort(
        (left, right) =>
          left.rank - right.rank ||
          right.workCount - left.workCount ||
          `${left.selection.originalName} ${left.selection.displayName}`.localeCompare(
            `${right.selection.originalName} ${right.selection.displayName}`,
            "zh-CN",
          ),
      )
      .slice(0, 8);
    const exactMatch = suggestions.some((suggestion) =>
      characterNames(suggestion).some(
        (item) => characterNameKey(item.name) === queryKey,
      ),
    );
    return exactMatch
      ? matches
      : [
          ...matches,
          { kind: "create" as const, query: normalizeEntityName(query) },
        ];
  }, [query, suggestions]);
  const selectedCharacterIds = new Set(
    values.flatMap((credit) =>
      credit.selection.kind === "existing"
        ? [credit.selection.characterId]
        : [],
    ),
  );
  const recommended = suggestions
    .filter((item) => !selectedCharacterIds.has(item.id))
    .slice(0, 10);
  const recommendedRow = useRef<HTMLDivElement>(null);
  const recommendedKey = recommended.map((item) => item.id).join(",");
  useLayoutEffect(() => {
    const row = recommendedRow.current;
    if (!row) return;
    const buttons = [...row.querySelectorAll<HTMLButtonElement>("[data-recommended-character]")];
    const update = () => {
      for (const button of buttons) button.inert = button.offsetTop + button.offsetHeight > row.clientHeight;
    };
    const observer = new ResizeObserver(update);
    observer.observe(row);
    buttons.forEach((button) => observer.observe(button));
    update();
    return () => observer.disconnect();
  }, [recommendedKey]);
  const activeCredit =
    portraitIndex === null ? null : (values[portraitIndex] ?? null);
  const activeFiles = faceSheetFiles[portraitIndex ?? -1] ?? EMPTY_FILES;
  const activeSuggestion =
    activeCredit?.selection.kind === "existing"
      ? (suggestionsById.get(activeCredit.selection.characterId) ?? null)
      : null;

  function addExisting(
    selection: Extract<CharacterSelection, { kind: "existing" }>,
  ) {
    changeValues([
      ...values,
      { selection, roleKey: "main", portrait: null, faceSheetBlobSha256s: [] },
    ]);
    setQuery("");
  }

  function remove(index: number) {
    onFaceSheetFilesRemove?.(index);
    setPortraitIndex((current) => {
      if (current === null || current < index) return current;
      return current === index ? null : current - 1;
    });
    setAliasEdit((current) => {
      if (!current || current.index < index) return current;
      return current.index === index
        ? null
        : { ...current, index: current.index - 1 };
    });
    changeValues(values.filter((_, itemIndex) => itemIndex !== index));
  }

  function saveAlias(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || !aliasEdit) return;
    const displayName = normalizeEntityName(aliasEdit.value);
    if (!displayName || !values[aliasEdit.index]) return;
    changeValues(
      values.map((credit, index) =>
        index === aliasEdit.index
          ? {
              ...credit,
              selection: { ...credit.selection, displayName },
              roleKey: aliasEdit.roleKey,
            }
          : credit,
      ),
    );
    setAliasEdit(null);
  }

  function startCreate(rawQuery: string, roleKey: CharacterRoleKey = "main") {
    const activeElement = document.activeElement;
    createReturnFocusRef.current =
      activeElement instanceof HTMLElement ? activeElement : null;
    const originalName = normalizeEntityName(rawQuery);
    setCreateQuery(originalName);
    createRoleRef.current = roleKey;
    setCreateOpen(true);
  }

  function addNewCharacter({ originalName, displayName }: CharacterNameInput) {
    const selection: CharacterSelection = {
      kind: "new",
      originalName,
      primaryName: displayName,
      displayName,
    };
    const credit: CharacterCreditSelection = {
      selection, roleKey: createRoleRef.current, portrait: null, faceSheetBlobSha256s: [],
    };
    const next = changeValues([...values, credit]);
    setQuery("");
    portraitReturnFocusRef.current = document.getElementById(id);
    setPortraitIndex(next.indexOf(credit));
  }

  function confirmPortrait({ files, portrait, faceSheetBlobSha256s }: PortraitDraft) {
    if (disabled || portraitIndex === null) return;
    onFaceSheetFilesChange?.(portraitIndex, files);
    changeValues(
      values.map((item, index) =>
        index === portraitIndex ? { ...item, portrait, faceSheetBlobSha256s } : item,
      ),
    );
    setPortraitIndex(null);
  }

  const reorder = useTokenReorder(
    values,
    (next) => {
      const indices = next.map((credit) => values.indexOf(credit));
      setPortraitIndex((current) => current === null ? null : indices.indexOf(current));
      setAliasEdit((current) => current === null ? null : {
        ...current, index: indices.indexOf(current.index),
      });
      changeValues(next, indices);
    },
    disabled,
  );

  const portraitDialog = (
    <Dialog.Root
      open={Boolean(activeCredit)}
      onOpenChange={(nextOpen) => !nextOpen && setPortraitIndex(null)}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className="inset-0 flex h-dvh w-full flex-col overflow-hidden sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[min(720px,90dvh)] sm:w-[min(64rem,calc(100vw-1rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg"
          id={`${id}-portrait-dialog`}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const returnFocus = portraitReturnFocusRef.current?.isConnected
              ? portraitReturnFocusRef.current
              : document.getElementById(id);
            returnFocus?.focus();
          }}
        >
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-3 pt-[max(.75rem,env(safe-area-inset-top))]">
            <div>
              <Dialog.Title>{t("upload.character.portraitTitle")}</Dialog.Title>
              <Dialog.Description className="mt-0.5 text-sm text-muted">
                {activeCredit ? characterCreditLabel(locale, activeCredit.selection) : ""}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button
                aria-label={t("upload.character.portraitClose")}
                size="icon"
                type="button"
                variant="ghost"
              >
                <X className="size-4" />
              </Button>
            </Dialog.Close>
          </div>
          {activeCredit?.selection.kind === "new" && onFaceSheetFilesChange ? (
            <UploadCharacterFaceSheets
              credit={activeCredit}
              disabled={disabled}
              files={activeFiles}
              key={`${characterSelectionKey(activeCredit.selection)}:${portraitIndex}`}
              onConfirm={confirmPortrait}
              sourceFiles={sourceFaceSheetFiles}
              sourceLoading={sourceFaceSheetsLoading}
              sourceWarnings={sourceFaceSheetWarnings}
            />
          ) : activeCredit ? (
            <PortraitSelectionWorkbench
              canUpload={Boolean(onFaceSheetFilesChange)}
              credit={activeCredit}
              disabled={disabled}
              files={activeFiles}
              key={`${characterSelectionKey(activeCredit.selection)}:${portraitIndex}`}
              onConfirm={confirmPortrait}
              suggestion={activeSuggestion}
              sheetsLoading={Boolean(activeSuggestion && !sheetResults[activeSuggestion.id] && !sheetErrors[activeSuggestion.id])}
              sheetsError={activeSuggestion && !sheetResults[activeSuggestion.id] ? sheetErrors[activeSuggestion.id] : undefined}
            />
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );

  return (
    <>
      <div className={cn("grid gap-2", disabled && "opacity-60")}>
        {name ? (
          <input
            name={name}
            readOnly
            type="hidden"
            value={JSON.stringify(values)}
          />
        ) : null}
        <div className="relative" ref={reorder.container} {...reorder.containerProps}>
          <SearchComboBox
            id={id}
            query={query}
            onQueryChange={setQuery}
            disabled={disabled}
            items={options}
            isDefaultOption={(option) =>
              option.kind === "create" || option.rank === 0
            }
            label={t("upload.metadata.characters")}
            placeholder={
              values.length ? t("upload.character.more") : t("upload.character.placeholder")
            }
            preserveHoverRows
            itemClassName="min-h-12"
            getKey={(option) =>
              option.kind === "create"
                ? `create:${option.query}`
                : option.selection.characterId
            }
            getText={(option) =>
              option.kind === "create"
                ? t("upload.character.newNamed", { name: option.query })
                : characterCreditLabel(locale, option.selection)
            }
            onChoose={(option) =>
              option.kind === "create"
                ? startCreate(option.query)
                : addExisting(option.selection)
            }
            onRemoveLast={() => {
              if (values.length) remove(values.length - 1);
            }}
            tokens={reorder.items.map(({ value: credit, index }) => {
              const selection = credit.selection;
              const label = characterCreditLabel(locale, selection);
              const suggestion =
                selection.kind === "existing"
                  ? (suggestionsById.get(selection.characterId) ?? null)
                  : null;
              const files = faceSheetFiles[index] ?? [];
              const missingPortrait = !hasPortrait(credit, suggestion);
              return (
                <TokenChip
                  {...reorder.chipProps(index)}
                  className={cn(
                    missingPortrait && "bg-red-700/10",
                    reorder.preview?.index === index && "opacity-25",
                  )}
                  disabled={disabled}
                  key={`${characterSelectionKey(selection)}:${index}`}
                  label={label}
                  onRemove={() => remove(index)}
                >
                  <Button
                    aria-controls={`${id}-portrait-dialog`}
                    aria-expanded={portraitIndex === index}
                    aria-haspopup="dialog"
                    aria-label={t("upload.character.choosePortrait", { name: label })}
                    className="group/portrait relative size-6 min-h-0 cursor-pointer overflow-hidden rounded-sm p-0 hover:bg-transparent"
                    disabled={disabled}
                    onClick={(event) => {
                      portraitReturnFocusRef.current = event.currentTarget;
                      setPortraitIndex(index);
                    }}
                    size="icon"
                    title={`${label} (${portraitStatus(credit, suggestion, files, t)})`}
                    type="button"
                    variant="ghost"
                  >
                    <LocalPortraitPreview
                      credit={credit}
                      files={files}
                      portrait={resolvePortrait(credit, suggestion)}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 grid place-items-center bg-black/55 text-white opacity-0 transition-opacity group-hover/portrait:opacity-100 group-focus-visible/portrait:opacity-100 motion-reduce:transition-none"
                    >
                      <Pencil className="size-3.5" />
                    </span>
                  </Button>
                  <span className="group/character-name inline-flex min-w-0 items-center">
                    <Button
                      {...reorder.handleProps(index)}
                      className={tokenDragHandleClassName}
                      aria-label={t("upload.character.reorder", { name: label })}
                      disabled={disabled}
                      type="button"
                      variant="ghost"
                      size="sm"
                    >
                      <span className="truncate">{label}</span>
                    </Button>
                    <span
                      className={cn(
                        badgeVariants({ variant: "neutral" }),
                        "ml-1.5 min-h-5 shrink-0 px-1.5 py-0 text-[10px] font-normal text-secondary",
                      )}
                    >
                      {t(`work.role.${credit.roleKey}`)}
                    </span>
                    {!disabled ? (
                      <Button
                        aria-controls={`${id}-alias-dialog`}
                        aria-expanded={aliasEdit?.index === index}
                        aria-haspopup="dialog"
                        aria-label={t("upload.character.editNamed", { name: label })}
                        data-token-hover-expansion=""
                        className="pointer-events-none size-5 min-h-0 w-0 shrink-0 -translate-x-1 cursor-pointer overflow-hidden rounded-sm p-0 text-current opacity-0 transition-[width,opacity,transform] group-hover/character-name:pointer-events-auto group-hover/character-name:w-5 group-hover/character-name:translate-x-0 group-hover/character-name:opacity-100 group-focus-within/character-name:pointer-events-auto group-focus-within/character-name:w-5 group-focus-within/character-name:translate-x-0 group-focus-within/character-name:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:w-5 [@media(hover:none)]:translate-x-0 [@media(hover:none)]:opacity-100 motion-reduce:transition-none"
                        onClick={(event) => {
                          aliasReturnFocusRef.current =
                            event.detail === 0
                              ? event.currentTarget
                              : document.getElementById(id);
                          setAliasEdit({
                            index,
                            value: selection.displayName,
                            roleKey: credit.roleKey,
                          });
                        }}
                        size="icon"
                        title={t("upload.character.edit")}
                        type="button"
                        variant="ghost"
                      >
                        <Pencil className="size-3" />
                      </Button>
                    ) : null}
                  </span>
                  {missingPortrait ? (
                    <span className="shrink-0 font-normal text-red-700 dark:text-destructive">{t("upload.character.portraitPending")}</span>
                  ) : null}
                </TokenChip>
              );
            })}
            renderItem={(option) => (
              <>
                {option.kind === "create" ? (
                  <>
                    <span>{t("upload.character.newNamed", { name: option.query })}</span>
                    <span className="shrink-0 text-xs text-muted">
                      {t("upload.character.enterChinese")}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="flex min-w-0 items-center gap-2">
                      <CharacterPortrait
                        className="size-9 rounded-md text-sm"
                        displayName={characterCreditLabel(locale, option.selection)}
                        portrait={option.defaultPortrait}
                        size={36}
                        toneKey={option.selection.characterId}
                      />
                      <span className="truncate">
                        {characterCreditLabel(locale, option.selection)}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">
                      {t("upload.staff.works", { count: option.workCount })}
                    </span>
                  </>
                )}
              </>
            )}
          />
        </div>

        <span className="text-xs text-muted">{t("upload.staff.enter")}</span>
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-1.5 overflow-hidden" ref={recommendedRow}>
            {recommended.length ? <span className="mr-1 shrink-0 text-xs text-muted">{t("upload.character.recommended")}</span> : null}
            {recommended.map((item) => (
              <Button
                className="h-8 min-h-8 rounded-full border-dashed px-2.5 text-xs font-normal text-muted hover:border-primary hover:text-primary"
                data-recommended-character={item.id}
                disabled={disabled}
                key={item.id}
                onClick={() =>
                  addExisting({
                    kind: "existing",
                    characterId: item.id,
                    originalName: item.originalName,
                    displayName: item.primaryName,
                  })
                }
                size="sm"
                type="button"
                variant="outline"
              >
                <CharacterPortrait
                  className="size-6 rounded-sm text-[11px]"
                  displayName={characterName(locale, item)}
                  portrait={item.defaultPortrait}
                  size={24}
                  toneKey={item.id}
                />
                {characterName(locale, item)}
              </Button>
            ))}
          </div>
          <CharacterCreditManager
            characterIndex={characterIndex}
            disabled={disabled}
            faceSheetFiles={faceSheetFiles}
            id={id}
            onChange={changeValues}
            onCreate={startCreate}
            onEditPortrait={(index, trigger) => {
              portraitReturnFocusRef.current = trigger;
              setPortraitIndex(index);
            }}
            onRestore={(next, restoredFiles) => {
              onChange(next);
              const indices = new Set([...Object.keys(faceSheetFiles), ...Object.keys(restoredFiles)]);
              for (const index of indices) onFaceSheetFilesChange?.(Number(index), restoredFiles[Number(index)] ?? EMPTY_FILES);
            }}
            renderPortrait={(index) => {
              const credit = values[index];
              const suggestion = credit.selection.kind === "existing"
                ? suggestionsById.get(credit.selection.characterId) ?? null : null;
              return <LocalPortraitPreview credit={credit} files={faceSheetFiles[index] ?? EMPTY_FILES} portrait={resolvePortrait(credit, suggestion)} size={28} />;
            }}
            suggestions={suggestions}
            values={values}
          />
        </div>
      </div>

      <Dialog.Root
        open={aliasEdit !== null}
        onOpenChange={(nextOpen) => !nextOpen && setAliasEdit(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content
            className="left-1/2 top-1/2 grid w-[min(92vw,28rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg p-5"
            id={`${id}-alias-dialog`}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const returnFocus = aliasReturnFocusRef.current?.isConnected
                ? aliasReturnFocusRef.current
                : document.getElementById(id);
              returnFocus?.focus();
            }}
          >
            <Dialog.Title>{t("upload.character.edit")}</Dialog.Title>
            <Dialog.Description className="sr-only">
              {t("upload.character.editDescription")}
            </Dialog.Description>
            <form className="grid gap-4" onSubmit={saveAlias}>
              <div className="grid gap-2">
                <Label
                  className="flex items-baseline gap-2"
                  htmlFor={`${id}-alias-name`}
                >
                  {t("upload.character.appearance")}
                  <span className="text-xs font-normal text-muted">
                    {t("upload.character.onlyGame")}
                  </span>
                </Label>
                <Input
                  disabled={disabled}
                  id={`${id}-alias-name`}
                  onChange={(event) =>
                    setAliasEdit((current) =>
                      current
                        ? { ...current, value: event.target.value }
                        : null,
                    )
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      (event.nativeEvent.isComposing || event.keyCode === 229)
                    ) {
                      event.preventDefault();
                    }
                  }}
                  required
                  value={aliasEdit?.value ?? ""}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`${id}-alias-role`}>{t("upload.character.role")}</Label>
                <SelectField
                  disabled={disabled}
                  id={`${id}-alias-role`}
                  onValueChange={(roleKey) => {
                    if (isCharacterRoleKey(roleKey)) {
                      setAliasEdit((current) =>
                        current ? { ...current, roleKey } : null,
                      );
                    }
                  }}
                  options={CHARACTER_ROLES.map((value) => ({ value, label: t(`work.role.${value}`) }))}
                  required
                  value={aliasEdit?.roleKey ?? "main"}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Dialog.Close asChild>
                  <Button type="button" variant="outline">
                    {t("play.save.cancel")}
                  </Button>
                </Dialog.Close>
                <Button
                  disabled={
                    disabled || !normalizeEntityName(aliasEdit?.value ?? "")
                  }
                  type="submit"
                >
                  {t("core.action.save")}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {portraitDialog}

      {reorder.preview ? (
        <TokenDragPreview element={reorder.preview.element} {...reorder.preview.chip} />
      ) : null}
      <CharacterCreateDialog
        description={
          t("upload.character.missing", { name: createQuery })
        }
        initialOriginalName={createQuery}
        onCreate={addNewCharacter}
        onOpenChange={setCreateOpen}
        open={createOpen}
        returnFocus={() =>
          createReturnFocusRef.current?.isConnected
            ? createReturnFocusRef.current
            : document.getElementById(id)
        }
        submitLabel={t("upload.character.addToUpload")}
        submittingLabel={t("upload.character.adding")}
        title={t("upload.character.createTitle")}
      />
    </>
  );
}

type PortraitGridSheet = {
  id: number;
  blobSha256: string;
  width: number;
  height: number;
  src?: string;
  label: string;
  file?: File;
};

type PortraitDraft = Pick<
  CharacterCreditSelection,
  "portrait" | "faceSheetBlobSha256s"
> & { files: File[] };

function PortraitSelectionWorkbench({
  canUpload,
  credit,
  disabled,
  files,
  onConfirm,
  suggestion,
  sheetsLoading,
  sheetsError,
}: {
  canUpload: boolean;
  credit: CharacterCreditSelection;
  disabled: boolean;
  files: File[];
  onConfirm: (draft: PortraitDraft) => void;
  suggestion: CharacterSuggestion | null;
  sheetsLoading: boolean;
  sheetsError?: string;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const [draft, setDraft] = useState<PortraitDraft>(() => ({
    files,
    portrait: credit.portrait,
    faceSheetBlobSha256s: credit.faceSheetBlobSha256s,
  }));
  const previews = useLocalFaceSheets(draft.files);
  const [portraitError, setPortraitError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [locateHash, setLocateHash] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const located = useRef<string | null>(null);
  const sheetsByHash = new Map<string, PortraitGridSheet>();
  for (const preview of previews) {
    sheetsByHash.set(preview.sha256, {
      ...preview,
      id: 0,
      blobSha256: preview.sha256,
      label: preview.file.name,
    });
  }
  for (const sheet of suggestion?.faceSheets ?? []) {
    if (!sheetsByHash.has(sheet.blobSha256)) {
      sheetsByHash.set(sheet.blobSha256, { ...sheet, label: sheet.sourcePageTitle || sheet.sourceSectionTitle || t("upload.portrait.sheetNumber", { id: sheet.id }) });
    }
  }
  const sheets = [...sheetsByHash.values()];
  const effectivePortrait = draft.portrait ?? suggestion?.defaultPortrait ?? null;
  const selectedSheet = effectivePortrait
    ? sheetsByHash.get(effectivePortrait.blobSha256)
    : undefined;
  const portrait = effectivePortrait && selectedSheet
    ? {
        ...effectivePortrait,
        faceSheetId: selectedSheet.id,
        width: selectedSheet.width,
        height: selectedSheet.height,
      }
    : draft.portrait
      ? null
      : suggestion?.defaultPortrait ?? null;
  const targetHash = locateHash ?? effectivePortrait?.blobSha256;
  const busy = disabled || uploading || sheetsLoading;
  const readingPreviews = draft.files.length > previews.length || sheetsLoading;

  async function addFaceSheetFiles(nextFiles: File[]) {
    if (!canUpload || busy || !nextFiles.length) return;
    setUploading(true);
    try {
      const existing = await Promise.all(
        draft.files.map(async (file) => ({
          file,
          ...(await inspectNamedFaceSheet(file, locale)),
        })),
      );
      const added = await Promise.all(
        nextFiles.map(async (file) => ({
          file,
          ...(await inspectNamedFaceSheet(file, locale)),
        })),
      );
      const uniqueSheets = [
        ...new Map(
          [...existing, ...added].map((sheet) => [sheet.sha256, sheet]),
        ).values(),
      ];
      setDraft((current) => ({
        files: uniqueSheets.map((sheet) => sheet.file),
        faceSheetBlobSha256s: uniqueSheets.map((sheet) => sheet.sha256),
        portrait: current.portrait ?? (
          suggestion?.defaultPortrait
            ? null
            : { blobSha256: added[0].sha256, row: 0, column: 0 }
        ),
      }));
      located.current = null;
      setLocateHash(added[0].sha256);
      setPortraitError(null);
    } catch (error) {
      setPortraitError(
        formatFeedbackError(error, locale, t("upload.portrait.sheetFailed")),
      );
    } finally {
      setUploading(false);
    }
  }

  useLayoutEffect(() => {
    const container = viewport.current;
    if (!container || !targetHash || located.current === targetHash) return;
    const target = container.querySelector<HTMLElement>(
      `[data-face-sheet="${targetHash}"]`,
    );
    if (!target) return;
    const bounds = container.getBoundingClientRect();
    const itemBounds = target.getBoundingClientRect();
    if (itemBounds.top < bounds.top)
      container.scrollTop += itemBounds.top - bounds.top;
    else if (itemBounds.bottom > bounds.bottom) {
      container.scrollTop += Math.min(
        itemBounds.top - bounds.top,
        itemBounds.bottom - bounds.bottom,
      );
    }
    located.current = targetHash;
  });

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:grid-rows-1">
      <section
        aria-label={t("upload.portrait.faces")}
        className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] border-b border-border sm:border-b-0 sm:border-r"
      >
        <header className="flex min-h-[65px] flex-wrap items-center justify-between gap-2 border-b border-border p-3">
          <div>
            <strong className="text-sm">{t("upload.portrait.faces")}</strong>
            <span className="ml-2 text-xs tabular-nums text-muted">{t("upload.cover.count", { count: sheets.length })}</span>
          </div>
          {canUpload ? (
            <Label
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "cursor-pointer",
                busy && "pointer-events-none opacity-50",
              )}
            >
              {uploading ? t("upload.portrait.reading") : t("upload.portrait.addFace")}
              <input
                accept="image/png"
                className="sr-only"
                disabled={busy}
                multiple
                type="file"
                onChange={(event) => {
                  const nextFiles = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  void addFaceSheetFiles(nextFiles);
                }}
              />
            </Label>
          ) : null}
          {portraitError || sheetsError ? (
            <p role="alert" className="w-full text-xs font-semibold text-red-700 dark:text-destructive">
              {portraitError || sheetsError}
            </p>
          ) : null}
        </header>
        <div ref={viewport} className="min-h-0 overflow-auto p-3 [overflow-anchor:none]">
          <FaceSheetGrid
            sheets={sheets}
            highlightedBlob={effectivePortrait?.blobSha256}
            disabled={busy}
            onSelectCell={(sheet, row, column) => {
              setLocateHash(null);
              setDraft((current) => ({
                ...current,
                portrait: { blobSha256: sheet.blobSha256, row, column },
              }));
            }}
            cellState={(sheet, row, column) => {
              const selected =
                effectivePortrait?.blobSha256 === sheet.blobSha256 &&
                effectivePortrait.row === row &&
                effectivePortrait.column === column;
              return { selected, highlighted: selected };
            }}
            renderFooter={(sheet) => sheet.file && canUpload ? (
                <div className="mt-1 flex justify-end">
                  <Button
                    aria-label={t("upload.portrait.removeNamed", { name: sheet.label })}
                    className="size-6 min-h-0 shrink-0 p-0"
                    disabled={busy}
                    size="icon"
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setLocateHash(null);
                      setDraft((current) => ({
                        files: current.files.filter((file) => file !== sheet.file),
                        faceSheetBlobSha256s: current.faceSheetBlobSha256s.filter(
                          (hash) => hash !== sheet.blobSha256,
                        ),
                        portrait:
                          current.portrait?.blobSha256 === sheet.blobSha256
                            ? null
                            : current.portrait,
                      }));
                      setPortraitError(null);
                    }}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
            ) : null}
          />
          {readingPreviews ? (
            <p role="status" className="text-sm text-muted">{t("upload.portrait.loadingFaces")}</p>
          ) : null}
          {!sheets.length && !draft.files.length && !sheetsLoading && !sheetsError ? (
            <EmptyState title={canUpload ? t("upload.portrait.emptyEditable") : t("upload.portrait.empty")} variant="plain" />
          ) : null}
        </div>
      </section>
      <section
        aria-label={t("upload.portrait.preview")}
        className="flex min-w-0 items-center gap-3 p-3 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:flex-col sm:justify-center sm:gap-4 sm:p-4"
      >
        <CharacterPortrait
          className="size-24 shrink-0 rounded-md"
          displayName={characterCreditLabel(locale, credit.selection)}
          portrait={portrait}
          previewSrc={selectedSheet?.src}
          size={96}
          toneKey={
            credit.selection.kind === "existing"
              ? credit.selection.characterId
              : credit.selection.originalName
          }
        />
        <div className="grid min-w-0 gap-2 sm:justify-items-center sm:text-center" aria-live="polite">
          <strong className="text-sm">
            {draft.portrait
              ? t("upload.portrait.gamePortrait")
              : suggestion?.defaultPortrait
                ? t("upload.portrait.defaultPortrait")
                : t("upload.portrait.unselected")}
          </strong>
          {effectivePortrait ? (
            <p className="m-0 text-xs text-muted">
              {t("upload.portrait.coords", { row: effectivePortrait.row + 1, column: effectivePortrait.column + 1 })}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              disabled={busy || !suggestion?.defaultPortrait}
              onClick={() => {
                located.current = null;
                setLocateHash(null);
                setDraft((current) => ({ ...current, portrait: null }));
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("upload.portrait.useDefault")}
            </Button>
            <Button
              disabled={busy || readingPreviews}
              onClick={() => onConfirm(draft)}
              size="sm"
              type="button"
            >
              {t("upload.extras.confirm")}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

function resolvePortrait(
  credit: CharacterCreditSelection,
  suggestion: CharacterSuggestion | null,
): CharacterPortraitValue | null {
  if (!credit.portrait) return suggestion?.defaultPortrait ?? null;
  if (credit.portrait.blobSha256 === suggestion?.defaultPortrait?.blobSha256) {
    return { ...suggestion.defaultPortrait, row: credit.portrait.row, column: credit.portrait.column };
  }
  const sheet = suggestion?.faceSheets.find(
    (item) => item.blobSha256 === credit.portrait?.blobSha256,
  );
  return sheet
    ? {
        faceSheetId: sheet.id,
        blobSha256: sheet.blobSha256,
        width: sheet.width,
        height: sheet.height,
        row: credit.portrait.row,
        column: credit.portrait.column,
      }
    : null;
}

function hasPortrait(
  credit: CharacterCreditSelection,
  suggestion: CharacterSuggestion | null,
): boolean {
  return Boolean(credit.portrait || suggestion?.defaultPortrait);
}

function portraitStatus(
  credit: CharacterCreditSelection,
  suggestion: CharacterSuggestion | null,
  files: File[],
  t: ReturnType<typeof useMessages>,
): string {
  const localIndex = credit.portrait
    ? credit.faceSheetBlobSha256s.indexOf(credit.portrait.blobSha256)
    : -1;
  const localFile = localIndex >= 0 ? (files[localIndex] ?? null) : null;
  if (credit.portrait) {
    const position = t("upload.portrait.coords", { row: credit.portrait.row + 1, column: credit.portrait.column + 1 });
    return localFile ? t("upload.portrait.uploaded", { name: localFile.name, position }) : t("upload.portrait.specified", { position });
  }
  if (suggestion?.defaultPortrait) return t("upload.portrait.useDefault");
  if (files.length) return t("upload.portrait.sheetsNoPortrait", { count: files.length });
  return t("upload.portrait.unselected");
}

function optionForSuggestion(
  suggestion: CharacterSuggestion,
  queryKey: string,
): ExistingOption | null {
  const match = characterNames(suggestion)
    .map((name) => ({
      ...name,
      rank: matchRank(characterNameKey(name.name), queryKey),
    }))
    .filter((name) => name.rank < 3)
    .sort(
      (left, right) => left.rank - right.rank || left.order - right.order,
    )[0];
  if (!match) return null;
  const displayName =
    match.order >= 2 || match.language === "zh" ? match.name : suggestion.primaryName;
  return {
    kind: "existing",
    selection: {
      kind: "existing",
      characterId: suggestion.id,
      originalName: suggestion.originalName,
      displayName,
    },
    defaultPortrait: suggestion.defaultPortrait,
    rank: match.rank,
    workCount: suggestion.workCount,
  };
}

function characterNames(suggestion: CharacterSuggestion): Array<{
  name: string;
  language: CharacterNameLanguage;
  order: number;
}> {
  return [
    { name: suggestion.originalName, language: "ja", order: 0 },
    { name: suggestion.primaryName, language: "zh", order: 1 },
    ...suggestion.aliases.map((alias, index) => ({
      ...alias,
      order: index + 2,
    })),
  ];
}

function matchRank(value: string, query: string): number {
  if (value === query) return 0;
  if (value.startsWith(query)) return 1;
  return value.includes(query) ? 2 : 3;
}

function LocalPortraitPreview({
  credit,
  files,
  portrait,
  size = 24,
}: {
  credit: CharacterCreditSelection;
  files: File[];
  portrait: CharacterPortraitValue | null;
  size?: 24 | 28;
}) {
  const locale = useUiLocale();
  const previews = useLocalFaceSheets(files);
  const preview =
    previews.find((item) => item.sha256 === credit.portrait?.blobSha256) ??
    null;
  const localPortrait =
    preview && credit.portrait?.blobSha256 === preview.sha256
      ? {
          faceSheetId: 0,
          blobSha256: preview.sha256,
          width: preview.width,
          height: preview.height,
          row: credit.portrait.row,
          column: credit.portrait.column,
        }
      : portrait;
  const selection = credit.selection;
  return (
    <CharacterPortrait
      className={cn("shrink-0 rounded-sm text-[11px]", size === 28 ? "size-7" : "size-6")}
      displayName={characterCreditLabel(locale, selection)}
      portrait={localPortrait}
      previewSrc={preview?.src ?? null}
      size={size}
      toneKey={
        selection.kind === "existing"
          ? selection.characterId
          : selection.originalName
      }
    />
  );
}

function useLocalFaceSheets(
  files: File[],
): Array<ReturnType<typeof localFaceSheetPreview>> {
  const [previews, setPreviews] = useState<
    Array<ReturnType<typeof localFaceSheetPreview>>
  >([]);
  useEffect(() => {
    let active = true;
    const pending = files.map((file) => ({
      file,
      src: URL.createObjectURL(file),
    }));
    void Promise.all(
      pending.map(async ({ file, src }) =>
        localFaceSheetPreview(
          file,
          src,
          await inspectCharacterFaceSheetFile(file),
        ),
      ),
    )
      .then((nextPreviews) => {
        if (active) setPreviews(nextPreviews);
      })
      .catch(() => {
        if (active) setPreviews([]);
      });
    return () => {
      active = false;
      pending.forEach(({ src }) => URL.revokeObjectURL(src));
    };
  }, [files]);
  return previews.filter((preview) => files.includes(preview.file));
}

function localFaceSheetPreview(
  file: File,
  src: string,
  sheet: Awaited<ReturnType<typeof inspectCharacterFaceSheetFile>>,
) {
  return { file, src, ...sheet };
}

async function inspectNamedFaceSheet(file: File, locale: UiLocale) {
  try {
    return await inspectCharacterFaceSheetFile(file);
  } catch (error) {
    const detail = formatFeedbackError(error, locale, translate(locale, "upload.portrait.sheetFailed"));
    throw new UiFeedbackError("upload.portrait.addFailed", { name: file.name, detail });
  }
}
