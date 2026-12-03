import { isAndroidClient } from "@/lib/browser/client-environment";
import { saveGeneratedFile } from "@/lib/browser/generated-file";
import { UiFeedbackDOMException, UiFeedbackError } from "@/lib/i18n/feedback";
import { translate } from "@/lib/i18n/core";
import { DEFAULT_UI_LOCALE, type UiLocale } from "@/lib/i18n/locale";
import { localRequest, type NativePlayerResources } from "@/lib/browser/android-local";
import type { WebPlayMetadata, WebPlayNetplay } from "./web-play-types";
import { requestOk } from "@/lib/ui/api-response";
import { easyRpgConfigArguments } from "@/lib/archive/easyrpg-config";
import { hasGameResources, readGamePackages } from "./web-play-opfs";
import { inspectImage, MAX_IMAGE_BYTES } from "@/lib/image-format";
import { parseSaveImports, saveArchiveBlob, saveArchiveFilename } from "./web-play-save-transfer";
import { seedBundledWebPlaySaves } from "./web-play-bundled-saves";
import { upgradeWebPlaySaves } from "./web-play-save-upgrade";
import { playerConfigDirectory, preparePlayerConfig } from "./web-play-player-config";
import { acquireGameResourceReadLock, acquireGameSaveLock } from "./web-play-locks";
import { getWebPlayInstallation, markWebPlayLastPlayed } from "./web-play-db";
import { gameResourceExpiresAt, renewGameBucket } from "./web-play-storage";
import { readGameRetentionDays } from "./web-play-retention";
import { notifyGameResourcesChanged } from "./web-play-events";
import { keyboardKeys } from "./web-play-keyboard-keys";
import gyokuroServicesUrl from "../../../scripts/easyrpg-game-services.js?url&no-inline";
import playerStyles from "../player.css?inline";

type PlayerWindow = Window & {
  console: Console;
  KeyboardEvent: typeof KeyboardEvent;
  createEasyRpgPlayer?: (options: Record<string, unknown>) => Promise<{
    captureScreenshot: () => Promise<PlayerScreenshot>;
    stop: () => Promise<void>;
  }>;
};

export type PlayerLogLevel = "debug" | "info" | "warning" | "error";

type PlayerLogHandler = (level: PlayerLogLevel, message: string) => void;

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

// Known FluidSynth Web and bundled SoundFont messages; retain other diagnostics.
const suppressedPlayerLogs = new Set([
  "fluidsynth: error: function fluid_stat is a stub, always returning -1",
  ...["Piano 1", "Piano 2", "Piano 3", "Honky-tonk"].map(
    (instrument) =>
      `fluidsynth: warning: Instrument '${instrument}': Some invalid generators were discarded, audible glitches are to be expected! Run fluidsynth in verbose mode for detailed information.`,
  ),
]);

export type PlayerSession = {
  ready: Promise<void>;
  captureScreenshot: () => Promise<PlayerScreenshot>;
  setButtonPressed: (button: PlayerButton, pressed: boolean, code?: string) => void;
  dispose: () => Promise<void>;
};

export type PlayerScreenshot = {
  blob: Blob;
  width: number;
  height: number;
};

type PlayerMetadata = Pick<WebPlayMetadata,
  "title" | "workId" | "archiveVersionId" | "manifestSha256" | "webPlayRevision" | "equivalentManifests" | "playKey" | "runtimeAssetBasePath" | "engineFamily" | "easyRpg"
> & WebPlayNetplay & { runtimeBasePath?: string; netplayLookup?: Promise<WebPlayNetplay | undefined> };

/** EasyRPG owns document-wide input, audio and timers. Destroy that document on exit. */
export function createPlayerSession(
  host: HTMLElement,
  metadata: PlayerMetadata,
  onLog: PlayerLogHandler,
  onFullscreen: () => void,
  onExit: () => void,
  onScreenshot: (image: PlayerScreenshot) => void,
  locale: UiLocale = DEFAULT_UI_LOCALE,
): PlayerSession {
  const native = isAndroidClient();
  const formatPlayerError = (error: unknown) => error instanceof UiFeedbackError
    ? translate(locale, error.messageKey, error.values)
    : error instanceof UiFeedbackDOMException
    ? translate(locale, error.messageKey)
    : formatLogValue(error);
  let nativeResources: NativePlayerResources | undefined;
  const lifetime = new AbortController();
  const resourceLifetime = new AbortController();
  const heldButtons = new Map<PlayerButton, { key: string; code: string; keyCode: number; location?: number }>();
  let disconnectLogs: (() => void) | undefined;
  let exporting = false;
  let runtime: Awaited<ReturnType<NonNullable<PlayerWindow["createEasyRpgPlayer"]>>> | undefined;
  let runtimeCreation: Promise<NonNullable<typeof runtime>> | undefined;
  let disposing: Promise<void> | undefined;
  let releaseResources: (() => void) | undefined;
  let releaseSaves: (() => void) | undefined;
  let played = false;
  let renewalTimer: ReturnType<typeof setInterval> | undefined;
  let renewal = Promise.resolve();
  const frame = document.createElement("iframe");
  frame.title = `${metadata.title} 游戏画面`;
  frame.className = "block h-full w-full border-0";
  frame.allow = "autoplay; fullscreen";

  function touchResources(recordLaunch = false): Promise<void> {
    if (native) return Promise.resolve();
    renewal = renewal.catch(() => {}).then(async () => {
      const current = await getWebPlayInstallation(metadata.playKey);
      const expires = current && gameResourceExpiresAt(current, await readGameRetentionDays());
      if (!current || current.status !== "ready" || (expires != null && expires <= Date.now()) || !await hasGameResources(current)) {
        throw new UiFeedbackError("play.diagnostic.resourcesRemoved");
      }
      const updated = await markWebPlayLastPlayed(metadata.playKey, recordLaunch);
      if (updated) await renewGameBucket(updated);
    });
    return renewal;
  }

  function refreshResources() {
    void touchResources().catch(error => {
      onLog("error", formatPlayerError(error));
      void dispose().then(onExit).catch(() => {});
    });
  }

  function setButtonPressed(button: PlayerButton, pressed: boolean, code?: string) {
    if (lifetime.signal.aborted || heldButtons.has(button) === pressed) return;
    const playerWindow = frame.contentWindow as PlayerWindow | null;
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

  function dispose(): Promise<void> {
    if (disposing) return disposing;
    for (const button of heldButtons.keys()) setButtonPressed(button, false);
    lifetime.abort();
    disposing = (async () => {
      try {
        const current = runtime ?? await runtimeCreation?.catch(() => undefined);
        await current?.stop();
      } catch (error) {
        disposing = undefined;
        throw error;
      }
      clearInterval(renewalTimer);
      document.removeEventListener("visibilitychange", refreshResources);
      if (played) await touchResources().catch(error => onLog("warning", formatPlayerError(error)));
      disconnectLogs?.();
      disconnectLogs = undefined;
      frame.remove();
      if (nativeResources) await localRequest("stop");
      resourceLifetime.abort();
      releaseResources?.();
      releaseResources = undefined;
      releaseSaves?.();
      releaseSaves = undefined;
      notifyGameResourcesChanged();
    })();
    // Cleanup on unmount cannot await; retain an error report for failed saves.
    void disposing.catch(error => onLog("error", formatPlayerError(error)));
    return disposing;
  }

  const ready = (async () => {
    let packages: Awaited<ReturnType<typeof readGamePackages>>;
    if (native) {
      nativeResources = await localRequest<NativePlayerResources>("start", { key: metadata.playKey });
      if (lifetime.signal.aborted) { await localRequest("stop"); lifetime.signal.throwIfAborted(); }
      packages = [];
    } else {
      releaseResources = await acquireGameResourceReadLock(metadata.playKey, resourceLifetime.signal);
      lifetime.signal.throwIfAborted();
      // Keep the Work-wide lock until stop() has flushed IDBFS successfully.
      releaseSaves = await acquireGameSaveLock(metadata.workId, resourceLifetime.signal);
      lifetime.signal.throwIfAborted();
      const installation = await getWebPlayInstallation(metadata.playKey);
      const expires = installation && gameResourceExpiresAt(installation, await readGameRetentionDays());
      if (installation?.status !== "ready" || (expires != null && expires <= Date.now())) {
        throw new UiFeedbackError("play.diagnostic.resourcesChanged");
      }
      const localRevision = installation.webPlayRevision ?? installation.manifestSha256;
      if (localRevision !== (metadata.webPlayRevision ?? metadata.manifestSha256) &&
          !metadata.equivalentManifests?.includes(localRevision)) throw new UiFeedbackError("play.diagnostic.indexMismatch");
      packages = await readGamePackages(
        installation, metadata.archiveVersionId, localRevision, lifetime.signal,
      );
      await seedBundledWebPlaySaves(metadata.workId, packages, lifetime.signal);
      await upgradeWebPlaySaves(metadata.workId, lifetime.signal);
    }
    const runtimeBasePath = nativeResources?.runtimeBasePath ?? metadata.runtimeBasePath;
    if (!runtimeBasePath) throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");
    await preparePlayerConfig(lifetime.signal, nativeResources);
    const indexPack = packages.find(pack => pack.metadata.files.some(file => file.filename.toLowerCase() === "/rules110/files.ini"));
    const legacyIndex = indexPack?.metadata.files.find(file => file.filename.toLowerCase() === "/rules110/files.ini");
    const rulesPack = packages.find(pack => pack.metadata.files.some(file => file.filename.toLowerCase() === "/gyokurorules.ini"));
    const rulesFile = rulesPack?.metadata.files.find(file => file.filename.toLowerCase() === "/gyokurorules.ini");
    const netplay = await metadata.netplayLookup ?? metadata;
    const nativeRules = (netplay.netplaySpaces || netplay.gyokuroLegacyEndpoint)
      ? nativeResources?.files.find(file => file.filename.toLowerCase() === "gyokurorules.ini") : undefined;
    const rulesIni = rulesPack && rulesFile ? await rulesPack.blob.slice(rulesFile.start, rulesFile.end).text()
      : nativeResources && nativeRules
        ? await (await requestOk(`${nativeResources.url}?start=${nativeRules.start}&size=${nativeRules.end - nativeRules.start}`,
          { signal: lifetime.signal })).text() : undefined;
    let recordingMaps: Record<number, number> | undefined;
    let mainRuleset: string | undefined;
    if (rulesIni) {
      mainRuleset = rulesIni.match(/^Main=(1\.1\.0|1\.2\.0)\r?$/m)?.[1];
      recordingMaps = Object.fromEntries([...rulesIni.matchAll(/^(\d+)=(\d+)\r?$/gm)].map(([, map, stage]) => [Number(map), Number(stage)]));
    }
    let switching = false;
    async function launch(legacy: boolean, resumeLobby: boolean) {
      let mounted = packages;
      if (legacy && indexPack && legacyIndex) {
        const index = await indexPack.blob.slice(legacyIndex.start, legacyIndex.end).text();
        const paths = new Map(packages.flatMap(pack => pack.metadata.files.map(file => [file.filename.toLowerCase(), { pack, file }] as const)));
        mounted = packages.map(pack => ({ blob: pack.blob, metadata: { files: [] } }));
        const mounts = new Map(packages.map((pack, index) => [pack, mounted[index]]));
        for (const name of index.trimEnd().split("\n")) {
          const path = "/" + name.toLowerCase();
          const replacement = path === "/rpg_rt.ldb" ? "/database.ldb" : path;
          const entry = paths.get("/rules110" + replacement) ?? paths.get(path);
          // The installer omits platform files that aren't used by Web.
          if (entry) mounts.get(entry.pack)!.metadata.files.push({ ...entry.file, filename: "/" + name });
        }
      }
      await load(frame, lifetime.signal, () => {
        // Preserve the runtime's existing URL options (e.g. load-game-id).
        frame.src = `/play/player.html${window.location.search}`;
        if (!frame.isConnected) host.appendChild(frame);
      });
      const playerWindow = frame.contentWindow as PlayerWindow | null;
      const playerDocument = frame.contentDocument;
      const canvas = playerDocument?.getElementById("canvas");
      if (!playerWindow || !playerDocument || !canvas)
        throw new UiFeedbackError("play.diagnostic.canvasCreate");

      // The isolated document needs its own compiled Tailwind utilities.
      const styles = playerDocument.createElement("style");
      styles.textContent = playerStyles;
      playerDocument.head.appendChild(styles);

      // Keep right-button input available to the game; cancel only the browser UI.
      playerDocument.addEventListener("contextmenu", (event) => event.preventDefault(), {
        signal: lifetime.signal,
      });

      // Capture Worker diagnostics forwarded by its iframe and keep DevTools output.
      disconnectLogs = connectPlayerLogs(playerWindow, lifetime.signal, onLog);

      const script = playerDocument.createElement("script");
      await load(script, lifetime.signal, () => {
        script.src = `${runtimeBasePath}/index.js`;
        playerDocument.head.appendChild(script);
      });
      if (!playerWindow.createEasyRpgPlayer)
        throw new UiFeedbackError("play.diagnostic.runtimeUnavailable");

      const args = metadata.easyRpg ? easyRpgConfigArguments(metadata.easyRpg) : [];
      if (!metadata.easyRpg && metadata.engineFamily === "rpg_maker_2003_maniac") args.push("--patch-maniac");
      args.push("--skip-logo", "--config-path", playerConfigDirectory);
      const loadId = new URLSearchParams(window.location.search).get("load-game-id");
      if (resumeLobby) args.push("--new-game", "--start-map-id", legacy ? "19" : "22", "--start-position", "0", "14");
      else if (loadId && /^\d+$/.test(loadId)) args.push("--load-game-id", loadId);
      const netplayEndpoint = legacy ? netplay.gyokuroLegacyEndpoint
        : !netplay.netplaySpaces && (legacyIndex || rulesIni) && !netplay.gyokuroLegacyEndpoint ? undefined : netplay.netplayEndpoint;
      lifetime.signal.throwIfAborted();
      runtimeCreation = playerWindow.createEasyRpgPlayer({
        packages: mounted,
        ...(netplay.netplaySpaces ? {
          gameServices: new URL(gyokuroServicesUrl, window.location.href).href,
          netplaySpaces: netplay.netplaySpaces,
          recordingMaps,
        } : rulesIni && netplay.gyokuroLegacyEndpoint ? {
          gameServices: new URL(gyokuroServicesUrl, window.location.href).href,
          netplaySpaces: { "1.2.0": netplayEndpoint, "1.1.0": netplay.gyokuroLegacyEndpoint },
          recordingMaps,
        } : {}),
        ...(legacyIndex && netplay.gyokuroLegacyEndpoint ? {
          gameServices: new URL(gyokuroServicesUrl, window.location.href).href,
          onEvent: async (event: { type: string }) => {
            if (event.type !== "gyokuro-switch" || switching || lifetime.signal.aborted) return;
            switching = true;
            try {
              for (const button of heldButtons.keys()) setButtonPressed(button, false);
              await runtime!.stop();
              runtime = undefined;
              runtimeCreation = undefined;
              disconnectLogs?.();
              lifetime.signal.throwIfAborted();
              await launch(!legacy, true);
              frame.contentDocument?.querySelector("canvas")?.focus();
            } catch (error) {
              if (!lifetime.signal.aborted) {
                onLog("error", formatPlayerError(error));
                void dispose().then(onExit);
              }
            } finally {
              switching = false;
            }
          },
        } : {}),
        nativeResources,
        audioProfile: nativeResources?.audioProfile,
        onSize: (width: number, height: number) => canvas.style.setProperty("--player-aspect", String(width / height)),
        onScreenshotFile: (_filename: string, bytes: Uint8Array) => {
          if (lifetime.signal.aborted) return;
          try {
            if (!ArrayBuffer.isView(bytes) || bytes.byteLength > MAX_IMAGE_BYTES) throw new UiFeedbackError("play.diagnostic.invalidScreenshot");
            const content = new Uint8Array(bytes);
            const image = inspectImage(content.buffer);
            if (image.format !== "png") throw new UiFeedbackError("play.diagnostic.invalidScreenshot");
            onScreenshot({ blob: new Blob([content], { type: "image/png" }), width: image.width, height: image.height });
          } catch (error) { onLog("error", formatPlayerError(error)); }
        },
        onSaveFile: async (filename: string, bytes: Uint8Array) => {
          if (exporting || lifetime.signal.aborted) return;
          exporting = true;
          try {
            if (!ArrayBuffer.isView(bytes) || bytes.byteLength > 16 * 1024 * 1024) throw new UiFeedbackError("play.diagnostic.saveDownloadInvalid");
            const content = new Uint8Array(bytes);
            const saves = await parseSaveImports([new File([content], filename)], lifetime.signal);
            lifetime.signal.throwIfAborted();
            if (nativeResources?.url) {
              let binary = "";
              for (let offset = 0; offset < bytes.length; offset += 0x8000) {
                binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
              }
              // This runs in the host/main frame, where the origin-scoped native bridge lives.
              await localRequest("exportSave", { url: nativeResources.url, name: saves[0].name, bytes: btoa(binary) });
              return;
            }
            await saveGeneratedFile(saveArchiveBlob(saves), saveArchiveFilename(metadata.title, metadata.workId), lifetime.signal);
          } catch (error) {
            if (!lifetime.signal.aborted) onLog("error", formatPlayerError(error));
          } finally { exporting = false; }
        },
        saveNative: (files: Record<string, string>) => localRequest("save", { url: nativeResources?.url, files }),
        workId: metadata.workId,
        runtimeBase: `${runtimeBasePath}/`,
        assetBase: new URL(`${nativeResources?.runtimeBasePath || metadata.runtimeAssetBasePath || runtimeBasePath}/`, playerWindow.location.href).href,
        arguments: args,
        netplayEndpoint: !netplay.netplaySpaces && mainRuleset === "1.1.0" ? netplay.gyokuroLegacyEndpoint : netplayEndpoint,
        signal: lifetime.signal,
        onError: (error: unknown) => onLog("error", formatPlayerError(error)),
        onFullscreen,
        onExit: () => { void dispose().then(onExit).catch(() => {}); },
      });
      runtime = await untilAborted(runtimeCreation, lifetime.signal);
    }
    await launch(false, false);
    lifetime.signal.throwIfAborted();
    await touchResources(true);
    lifetime.signal.throwIfAborted();
    played = true;
    renewalTimer = setInterval(refreshResources, 60_000);
    document.addEventListener("visibilitychange", refreshResources);
    notifyGameResourcesChanged();
  })().catch((error: unknown) => {
    const failure = error instanceof UiFeedbackError || error instanceof UiFeedbackDOMException
      ? error : new Error(formatLogValue(error));
    void dispose();
    throw failure;
  });
  async function captureScreenshot(): Promise<PlayerScreenshot> {
    await ready;
    lifetime.signal.throwIfAborted();
    return untilAborted(runtime!.captureScreenshot(), lifetime.signal);
  }

  return { ready, captureScreenshot, setButtonPressed, dispose };
}

function connectPlayerLogs(
  playerWindow: PlayerWindow,
  signal: AbortSignal,
  onLog: PlayerLogHandler,
): () => void {
  const methods = {
    debug: "debug",
    log: "info",
    info: "info",
    warn: "warning",
    error: "error",
  } as const;
  const restore: (() => void)[] = [];
  const forward = (level: PlayerLogLevel, values: unknown[]) => {
    if (signal.aborted) return;
    const message = values
      .map(formatLogValue)
      .join(" ")
      .split(/\r?\n/)
      .filter((line) => !suppressedPlayerLogs.has(line.trim()))
      .join("\n");
    if (message.trim()) onLog(level, message);
  };

  for (const method of Object.keys(methods) as (keyof typeof methods)[]) {
    const original = playerWindow.console[method];
    playerWindow.console[method] = (...values: unknown[]) => {
      original.apply(playerWindow.console, values);
      forward(methods[method], values);
    };
    restore.push(() => {
      playerWindow.console[method] = original;
    });
  }

  playerWindow.addEventListener(
    "error",
    (event) => forward("error", [event.error ?? event.message]),
    { signal },
  );
  playerWindow.addEventListener(
    "unhandledrejection",
    (event) => forward("error", [event.reason]),
    { signal },
  );

  return () => restore.forEach((reset) => reset());
}

function formatLogValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    // Errors originate in another window, so instanceof Error is unreliable.
    if ("stack" in value && typeof value.stack === "string") return value.stack;
    if ("message" in value && typeof value.message === "string") return value.message;
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      // Console output may contain circular objects.
    }
  }
  return String(value);
}

function load(
  element: HTMLElement,
  signal: AbortSignal,
  start: () => void,
): Promise<void> {
  signal.throwIfAborted();
  return untilAborted(
    new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        element.removeEventListener("load", loaded);
        element.removeEventListener("error", failed);
        signal.removeEventListener("abort", canceled);
      };
      const loaded = () => {
        cleanup();
        resolve();
      };
      const failed = () => {
        cleanup();
        reject(new UiFeedbackError("play.diagnostic.runtimeLoad"));
      };
      const canceled = () => {
        cleanup();
        reject(signal.reason);
      };
      const timer = setTimeout(failed, 15_000);
      element.addEventListener("load", loaded);
      element.addEventListener("error", failed);
      signal.addEventListener("abort", canceled, { once: true });
      start();
    }),
    signal,
  );
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
  });
}
