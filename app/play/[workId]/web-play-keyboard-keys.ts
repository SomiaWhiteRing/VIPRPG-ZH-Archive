export type KeyboardKey = {
  code: string;
  key: string;
  keyCode: number;
  label: string;
  location: number;
  unsupported?: boolean;
};

type KeyEntry = [code: string, key: string, keyCode: number, label?: string, location?: number];

const entries: KeyEntry[] = [
  ...Array.from({ length: 26 }, (_, index): KeyEntry => {
    const letter = String.fromCharCode(65 + index);
    return [`Key${letter}`, letter.toLowerCase(), 65 + index, letter];
  }),
  ...Array.from({ length: 10 }, (_, index): KeyEntry => [`Digit${index}`, String(index), 48 + index]),
  ...Array.from({ length: 12 }, (_, index): KeyEntry => [`F${index + 1}`, `F${index + 1}`, 112 + index]),
  ...Array.from({ length: 10 }, (_, index): KeyEntry => [`Numpad${index}`, String(index), 96 + index, `Num ${index}`, 3]),
  ["Escape", "Escape", 27, "Esc"], ["Backspace", "Backspace", 8, "⌫"],
  ["Tab", "Tab", 9], ["CapsLock", "CapsLock", 20, "Caps"],
  ["Enter", "Enter", 13], ["Space", " ", 32, "Space"],
  ["ShiftLeft", "Shift", 16, "Shift", 1], ["ShiftRight", "Shift", 16, "Shift", 2],
  ["ControlLeft", "Control", 17, "Ctrl", 1], ["ControlRight", "Control", 17, "Ctrl", 2],
  ["AltLeft", "Alt", 18, "Alt", 1], ["AltRight", "Alt", 18, "Alt", 2],
  ["MetaLeft", "Meta", 91, "Win", 1], ["MetaRight", "Meta", 92, "Win", 2],
  ["ContextMenu", "ContextMenu", 93, "Menu"],
  ["Backquote", "`", 192], ["Minus", "-", 189], ["Equal", "=", 187],
  ["BracketLeft", "[", 219], ["BracketRight", "]", 221], ["Backslash", "\\", 220],
  ["Semicolon", ";", 186], ["Quote", "'", 222], ["Comma", ",", 188],
  ["Period", ".", 190], ["Slash", "/", 191],
  ["Insert", "Insert", 45, "Ins"], ["Delete", "Delete", 46, "Del"],
  ["Home", "Home", 36], ["End", "End", 35],
  ["PageUp", "PageUp", 33, "PgUp"], ["PageDown", "PageDown", 34, "PgDn"],
  ["ArrowUp", "ArrowUp", 38, "↑"], ["ArrowDown", "ArrowDown", 40, "↓"],
  ["ArrowLeft", "ArrowLeft", 37, "←"], ["ArrowRight", "ArrowRight", 39, "→"],
  ["PrintScreen", "PrintScreen", 44, "PrtSc"], ["ScrollLock", "ScrollLock", 145, "ScrLk"],
  ["Pause", "Pause", 19], ["NumLock", "NumLock", 144, "Num", 3],
  ["NumpadDivide", "/", 111, "Num /", 3], ["NumpadMultiply", "*", 106, "Num *", 3],
  ["NumpadSubtract", "-", 109, "Num -", 3], ["NumpadAdd", "+", 107, "Num +", 3],
  ["NumpadDecimal", ".", 110, "Num .", 3], ["NumpadEnter", "Enter", 13, "Num Enter", 3],
];

// These codes have no mapping in the current Web runtime; keep their keyboard positions.
const unsupportedCodes = new Set(["MetaLeft", "MetaRight", "ContextMenu", "PrintScreen", "Pause"]);
export const keyboardKeys: Readonly<Record<string, KeyboardKey>> = Object.fromEntries(entries.map(
  ([code, key, keyCode, label = key, location = 0]) => [code, { code, key, keyCode, label, location, unsupported: unsupportedCodes.has(code) }],
));

export const keyboardGroups = [
  { id: "move", keys: ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] },
  { id: "confirm", keysLabel: "Z / Enter / Space", keys: ["KeyZ", "Enter", "Space"] },
  { id: "cancel", keysLabel: "X / Esc", keys: ["KeyX", "Escape"] },
  { id: "engine", keys: ["F1", "F2", "F7", "F9", "KeyE", "Backquote", "KeyF", "KeyG", "ShiftLeft", "ShiftRight"] },
] satisfies { id: "move" | "confirm" | "cancel" | "engine"; keysLabel?: string; keys: string[] }[];

// NumpadEnter shares Enter's engine input; reserve it along with the default controls.
export const reservedKeyboardCodes = new Set([...keyboardGroups.flatMap((group) => group.keys), "NumpadEnter"]);

export function isCustomKeyboardCode(value: unknown): value is string {
  return typeof value === "string" && Object.hasOwn(keyboardKeys, value)
    && !keyboardKeys[value].unsupported && !reservedKeyboardCodes.has(value);
}

const playerButtons = {
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  decision: { key: "z", code: "KeyZ", keyCode: 90 },
  cancel: { key: "x", code: "KeyX", keyCode: 88 },
  shift: { key: "Shift", code: "ShiftLeft", keyCode: 16 },
  menu: { key: "F1", code: "F1", keyCode: 112 },
  debug: { key: "F9", code: "F9", keyCode: 120 },
  highlight: { key: "e", code: "KeyE", keyCode: 69 },
  log: { key: "`", code: "Backquote", keyCode: 192 },
  fastForward3: { key: "f", code: "KeyF", keyCode: 70 },
  fastForward10: { key: "g", code: "KeyG", keyCode: 71 },
  digit1: { key: "1", code: "Digit1", keyCode: 49 },
  digit2: { key: "2", code: "Digit2", keyCode: 50 },
  digit3: { key: "3", code: "Digit3", keyCode: 51 },
  digit4: { key: "4", code: "Digit4", keyCode: 52 },
} as const;

export type PlayerButton = keyof typeof playerButtons;

export function createPlayerButtons(frame: HTMLIFrameElement, signal: AbortSignal) {
  const heldButtons = new Map<PlayerButton, { key: string; code: string; keyCode: number; location?: number }>();
  function setButtonPressed(button: PlayerButton, pressed: boolean, code?: string) {
    if (signal.aborted || heldButtons.has(button) === pressed) return;
    const playerWindow = frame.contentWindow as (Window & typeof globalThis) | null;
    const canvas = frame.contentDocument?.querySelector("canvas");
    if (!playerWindow || !canvas) return;
    const key: { key: string; code: string; keyCode: number; location?: number } | undefined = heldButtons.get(button) ?? (code ? keyboardKeys[code] : playerButtons[button]);
    if (!key) return;
    if (pressed) heldButtons.set(button, key);
    else heldButtons.delete(button);
    const modifierHeld = (name: string) => [...heldButtons.values()].some((held) => held.key === name);
    // The host forwards this document's key events to the engine Worker.
    canvas.dispatchEvent(new playerWindow.KeyboardEvent(pressed ? "keydown" : "keyup", {
      ...key,
      which: key.keyCode,
      location: key.location ?? (button === "shift" ? 1 : 0),
      shiftKey: modifierHeld("Shift"),
      ctrlKey: modifierHeld("Control"),
      altKey: modifierHeld("Alt"),
      bubbles: true,
      cancelable: true,
    }));
  }

  function releaseButtons() {
    for (const button of heldButtons.keys()) setButtonPressed(button, false);
  }
  return { setButtonPressed, releaseButtons };
}
