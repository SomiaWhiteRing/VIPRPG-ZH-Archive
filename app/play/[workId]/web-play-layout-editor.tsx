import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import * as Dialog from "@/app/components/ui/dialog";
import { Check, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { customControlIds, getControlLabel, getLayoutControlIds, isActionId, isCustomControlId } from "./web-play-controls-preferences";
import type { ControlId, ControlLayout, ControlPlacement, ActionId, CustomControlId, DisplayOrientation } from "./web-play-controls-preferences";
import { WebPlayKeyboard } from "./web-play-keyboard";
import { reservedKeyboardCodes } from "./web-play-keyboard-keys";

type Props = {
  orientation: DisplayOrientation;
  layout: ControlLayout;
  selected: ControlId;
  dragging: boolean;
  touchEnabled: boolean;
  onTouchEnabledChange: (enabled: boolean) => void;
  onSplitDpadChange: (split: boolean) => void;
  onCustomKeyChange: (id: CustomControlId | ActionId, code: string) => void;
  onSelect: (id: ControlId) => void;
  onChange: (id: ControlId, change: Partial<ControlPlacement>) => void;
  onReset: () => void;
  onCancel: () => void;
  onSave: () => void;
};

const buttonClass = "border-white/40 bg-zinc-900 text-white hover:border-white hover:bg-zinc-700 hover:text-white";

export function WebPlayLayoutEditor({ orientation, layout, selected, dragging, touchEnabled, onTouchEnabledChange, onSplitDpadChange, onCustomKeyChange, onSelect, onChange, onReset, onCancel, onSave }: Props) {
  const t = useMessages();
  const locale = useUiLocale();
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const actions = actionsRef.current;
    if (!actions) return;
    const fit = () => editorRef.current?.style.setProperty("--layout-toolbar-offset", `${actions.offsetHeight + 12}px`);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(actions);
    return () => observer.disconnect();
  }, []);

  const control = layout.buttons[selected];
  const label = getControlLabel(layout, selected, locale);
  const binding = isCustomControlId(selected) ? layout.customKeys[selected]
    : isActionId(selected) ? layout.actionKeys?.[selected] : undefined;
  const disabledCodes = layout.actionKeys ? new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) : new Set([...reservedKeyboardCodes, ...customControlIds.filter((id) => id !== selected).map((id) => layout.customKeys[id])]);
  const panelPosition = orientation === "portrait"
    ? control.y < 0.5
      ? "bottom-0 left-0 right-0 mx-auto max-h-[calc(50%-0.5rem)] w-[min(20rem,100%)]"
      : "left-0 right-0 top-(--layout-toolbar-offset) mx-auto max-h-[max(0px,calc(50%-var(--layout-toolbar-offset)-0.5rem))] w-[min(20rem,100%)]"
    : control.x < 0.5
      ? "right-0 top-(--layout-toolbar-offset) max-h-[max(0px,calc(100%-var(--layout-toolbar-offset)))] w-[min(20rem,calc(50%-0.5rem))]"
      : "left-0 top-(--layout-toolbar-offset) max-h-[max(0px,calc(100%-var(--layout-toolbar-offset)))] w-[min(20rem,calc(50%-0.5rem))]";
  return (
    <div className={dragging ? "pointer-events-none invisible absolute inset-0 z-40" : "pointer-events-none absolute inset-0 z-40"} ref={editorRef}>
      <div className="pointer-events-auto absolute right-0 top-0 flex max-w-full flex-wrap justify-end gap-1" ref={actionsRef}>
        <Button aria-checked={touchEnabled} className={buttonClass} onClick={() => onTouchEnabledChange(!touchEnabled)} role="checkbox" size="sm" type="button" variant="outline">
          {t("play.touch.touch")}
          <span aria-hidden className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm border border-white/70">
            {touchEnabled ? <Check /> : null}
          </span>
        </Button>
        <Button aria-expanded={propertiesOpen} aria-controls="web-play-layout-properties" className={`${buttonClass} aria-expanded:border-yellow-300 aria-expanded:bg-zinc-700 aria-expanded:text-yellow-200 aria-expanded:ring-1 aria-expanded:ring-yellow-300`} onClick={() => setPropertiesOpen(!propertiesOpen)} size="sm" type="button" variant="outline">
          {t("play.touch.properties")}<span aria-hidden className="text-[10px]">{propertiesOpen ? "▲" : "▼"}</span>
        </Button>
        <Button className={buttonClass} onClick={onReset} size="sm" type="button" variant="outline">{t("play.touch.reset")}</Button>
        <Button className={buttonClass} onClick={onCancel} size="sm" type="button" variant="outline">{t("play.save.cancel")}</Button>
        <Button className={buttonClass} onClick={onSave} size="sm" type="button" variant="outline">{t("core.action.save")}</Button>
      </div>
      <div className={propertiesOpen ? `pointer-events-auto absolute ${panelPosition} overflow-y-auto overscroll-contain rounded-lg border border-white/25 bg-zinc-950 p-3 text-white` : "hidden"} id="web-play-layout-properties">
        <div aria-label={t("play.touch.selectGroup")} className="mb-3 flex flex-wrap gap-1.5" role="group">
          {getLayoutControlIds(layout).map((id) => {
            const visible = layout.buttons[id].visible;
            const label = getControlLabel(layout, id, locale);
            return (
              <Button
                aria-label={t(visible ? "play.touch.select" : "play.touch.add", { label })}
                aria-pressed={selected === id && visible}
                className={`${buttonClass} aria-pressed:border-white aria-pressed:bg-zinc-600`}
                key={id}
                onClick={() => {
                  if (!visible) onChange(id, { visible: true });
                  onSelect(id);
                }}
                size="sm"
                type="button"
                variant="outline"
              >{visible ? label : `＋ ${label}`}</Button>
            );
          })}
        </div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">{label}</span>
          {control.visible ? (
            <Button aria-label={t("play.touch.hide", { label })} className={buttonClass} onClick={() => onChange(selected, { visible: false })} size="sm" type="button" variant="outline">{t("admin.discussionTags.hide")}</Button>
          ) : null}
        </div>
        {selected === "debug" || selected === "highlight" ? (
          <p className="mb-2 mt-0 text-xs text-white/80">
            {selected === "debug"
              ? t("play.touch.debugHint")
              : t("play.touch.highlightHint")}
          </p>
        ) : null}
        {selected === "dpad" || selected === "up" || selected === "left" || selected === "right" || selected === "down" ? (
          <Button aria-checked={layout.splitDpad} className={buttonClass} onClick={() => onSplitDpadChange(!layout.splitDpad)} role="checkbox" size="sm" type="button" variant="outline">
            {t("play.touch.split")}
            <span aria-hidden className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm border border-white/70">
              {layout.splitDpad ? <Check /> : null}
            </span>
          </Button>
        ) : null}
        {binding && (isCustomControlId(selected) || isActionId(selected)) ? (
          <Dialog.Root open={keyboardOpen} onOpenChange={setKeyboardOpen}>
            <Dialog.Trigger asChild>
              <Button className={buttonClass} size="sm" type="button" variant="outline">{t("play.touch.custom")}</Button>
            </Dialog.Trigger>
            <Dialog.Portal container={editorRef.current}>
              <Dialog.Overlay className="pointer-events-auto absolute" />
              <Dialog.Content className="web-play-controls-help pointer-events-auto absolute left-1/2 top-1/2 max-h-[calc(100%-1rem)] w-[calc(100%-1rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg p-3">
                <div className="mb-3 flex items-start justify-between gap-3">
                  <div>
                    <Dialog.Title>{t("play.touch.customTitle")}</Dialog.Title>
                    <Dialog.Description className="mb-0 mt-1 text-xs text-muted">{layout.actionKeys ? label : t("play.touch.customHint")}</Dialog.Description>
                  </div>
                  <Dialog.Close asChild><Button aria-label={t("play.touch.closeKeyboard")} size="icon" type="button" variant="outline"><X aria-hidden /></Button></Dialog.Close>
                </div>
                <div className="web-play-help-board overflow-x-auto">
                  <WebPlayKeyboard disabledCodes={disabledCodes} onSelect={(code) => { onCustomKeyChange(selected, code); setKeyboardOpen(false); }} value={binding} />
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        ) : null}
        <LayoutSlider label={t("play.touch.size")} value={Math.round(control.size * 100)} min={50} max={200} onChange={(value) => onChange(selected, { size: value / 100 })} />
        <LayoutSlider label={t("play.touch.transparency")} value={Math.round((1 - control.opacity) * 100)} min={0} max={100} onChange={(value) => onChange(selected, { opacity: 1 - value / 100 })} />
      </div>
    </div>
  );
}

function LayoutSlider({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return (
    <div className="mt-3">
      <div className="flex justify-between gap-2 text-xs"><span>{label}</span><span>{value}%</span></div>
      <Input aria-label={label} aria-valuetext={`${value}%`} className="h-9 cursor-pointer touch-none border-0 bg-transparent p-0 accent-white shadow-none" type="range" min={min} max={max} step={1} value={value} onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
    </div>
  );
}
