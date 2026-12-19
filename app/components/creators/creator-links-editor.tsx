import { useMessages } from "@/lib/i18n/react";
import { GripVertical } from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { TokenDragPreview } from "@/app/components/ui/token-input";
import { useTokenReorder } from "@/app/components/ui/use-token-reorder";
import { CustomSelect } from "@/app/components/ui/custom-select";
import { AddInformationButton, InformationRow } from "@/app/components/ui/information-editor";
import { Input } from "@/app/components/ui/input";
import { CREATOR_LINK_LIMITS, CREATOR_LINK_PRESETS, type CreatorLink } from "@/lib/creator-links";
import { useId, useState } from "react";

type LinkRow = CreatorLink & { id: string; custom: boolean };

export function CreatorLinksEditor({
  initialLinks,
  disabled = false,
  onChange,
}: {
  initialLinks: CreatorLink[];
  disabled?: boolean;
  onChange?: (links: CreatorLink[]) => void;
}) {
  const t = useMessages();
  const prefix = useId();
  const [rows, setRows] = useState<LinkRow[]>(() => initialLinks.map((link, index) => ({
    ...link, id: String(index), custom: !CREATOR_LINK_PRESETS.some((label) => label === link.label),
  })));
  function change(next: LinkRow[]) {
    setRows(next);
    onChange?.(next.map(({ label, url }) => ({ label, url })));
  }
  function update(id: string, patch: Partial<LinkRow>) {
    change(rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  }
  const reorder = useTokenReorder(rows, change, disabled || rows.length < 2);
  return (
    <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-semibold">{t("creator.links.website")}</legend>
      <input type="hidden" name="links_json" value={JSON.stringify(rows.map(({ label, url }) => ({ label, url })))} />
      <div className="relative grid min-w-0 gap-2 empty:hidden" ref={reorder.container} {...reorder.containerProps}>
        {reorder.items.map(({ value: row, index }) => (
          <div key={row.id} {...reorder.chipProps(index)}
            className={`flex min-w-0 items-start gap-1 bg-card ${reorder.preview?.index === index ? "opacity-25" : ""}`}>
            {rows.length > 1 && (
              <Button type="button" variant="ghost" size="icon" {...reorder.handleProps(index)}
                className="w-7 touch-none cursor-grab active:cursor-grabbing" disabled={disabled}
                aria-label={t("token.reorder", { value: row.url || t("creator.links.url", { index: index + 1 }) })}>
                <GripVertical aria-hidden />
              </Button>
            )}
            <div className="min-w-0 flex-1">
              <InformationRow disabled={disabled} removeLabel={t("creator.links.remove", { index: index + 1 })}
                removeFocusId={`${prefix}-add`} onRemove={() => change(rows.filter((item) => item.id !== row.id))}
                label={<CustomSelect id={`${prefix}-${row.id}-type`} label={t("creator.links.platform", { index: index + 1 })}
                  value={row.custom ? "custom" : row.label} customValue={row.label} customOption="custom"
                  placeholder={t("creator.links.choose")} disabled={disabled} required maxLength={CREATOR_LINK_LIMITS.label}
                  options={[...CREATOR_LINK_PRESETS.map((label) => ({ value: label, label })), { value: "custom", label: t("library.custom") }]}
                  onChange={(value, customValue) => update(row.id, { custom: value === "custom", label: value === "custom" ? customValue : value })} />}>
                <Input className="px-2 sm:px-3" aria-label={t("creator.links.url", { index: index + 1 })} type="url" placeholder="https://" value={row.url} required maxLength={CREATOR_LINK_LIMITS.url}
                  onChange={(event) => update(row.id, { url: event.target.value })} />
              </InformationRow>
            </div>
          </div>
        ))}
      </div>
      {reorder.preview && <TokenDragPreview element={reorder.preview.element} {...reorder.preview.chip} />}
      <AddInformationButton id={`${prefix}-add`} disabled={disabled} onAdd={() => {
        const id = crypto.randomUUID();
        change([...rows, { id, label: "", url: "", custom: false }]);
        return `${prefix}-${id}-type`;
      }}>{t("creator.links.add")}</AddInformationButton>
    </fieldset>
  );
}
