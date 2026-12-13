import { useEffect, useRef, useState } from "react";
import { SEA_ROOM_LIMIT, type SeaEvent, type SeaMessage, type SeaPublishResult, type SeaWindow } from "@/lib/dto/sea";
import { requestJson } from "@/lib/ui/api-response";
import { translate } from "@/lib/i18n/core";
import { UI_LOCALE_PARAM, type UiLocale } from "@/lib/i18n/locale";

const heartbeatMs = 25_000;
const responseMs = 15_000;
const stableMs = 60_000;

export function useSeaRoom(initial: SeaWindow, locale: UiLocale) {
  const [room, setRoom] = useState(initial);
  const current = useRef(initial);
  const onPublish = useRef<(result: SeaPublishResult) => void>(() => {});

  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loading: AbortController | undefined;
    let failures = 0;
    let syncedAt = 0;
    let canSync = false;
    let paused = document.hidden || !navigator.onLine;
    let away = false;
    let target = current.current.revision;
    const pending = new Map<number, SeaMessage>();

    // The HTTP response and the broadcast can arrive in either order. A
    // revision without a message (e.g. moderation) requires a real snapshot.
    function advance(revision: number, message?: SeaMessage) {
      if (revision <= current.current.revision) return;
      target = Math.max(target, revision);
      if (message && pending.size < SEA_ROOM_LIMIT) pending.set(revision, message);
      let next = current.current;
      while (pending.has(next.revision + 1)) {
        const id = next.revision + 1;
        const entry = pending.get(id)!;
        pending.delete(id);
        next = { revision: id, messages: [...next.messages, entry].slice(-SEA_ROOM_LIMIT) };
      }
      if (next !== current.current) {
        current.current = next;
        setRoom(next);
      }
      if (target > next.revision && !loading && !paused) void refresh();
    }

    async function refresh() {
      const requested = target;
      const controller = new AbortController();
      loading = controller;
      const timeout = setTimeout(() => controller.abort(), responseMs);
      try {
        const detail = translate(locale, "sea.sync");
        const snapshot = await requestJson<SeaWindow>(
          `/api/sea/messages?format=text&${UI_LOCALE_PARAM}=${locale}`,
          { signal: controller.signal, cache: "no-store" }, detail,
        );
        if (loading !== controller) return;
        if ("font" in snapshot || snapshot.revision < requested) throw new Error(detail);
        loading = undefined;
        if (snapshot.revision > current.current.revision) {
          current.current = { revision: snapshot.revision, messages: snapshot.messages };
          setRoom(current.current);
          for (const id of pending.keys()) if (id <= snapshot.revision) pending.delete(id);
        }
        if (target > current.current.revision) advance(target);
      } catch {
        if (loading === controller) retry();
      } finally {
        clearTimeout(timeout);
      }
    }

    onPublish.current = result => {
      // A replay refers to an older message but carries the *current* room
      // revision. Never append it as a new event, especially after a hide.
      advance(result.revision, result.repeated ? undefined : result.message);
    };

    function stop() {
      clearTimeout(timer);
      const previous = socket;
      socket = undefined;
      syncedAt = 0;
      canSync = false;
      loading?.abort();
      loading = undefined;
      previous?.close();
    }

    function retry() {
      stop();
      if (paused) return;
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
      timer = setTimeout(connect, delay + Math.random() * 500);
    }

    // One timer owns the next action: connect, await sync, ping, or time out.
    function probe(resume: boolean) {
      if (!socket || socket.readyState !== WebSocket.OPEN) return retry();
      socket.send(resume && canSync ? "sync" : "ping");
      timer = setTimeout(retry, resume ? responseMs : 45_000);
    }

    function connect() {
      if (paused || socket) return;
      const url = new URL("/api/sea/socket?format=text", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const connection = new WebSocket(url);
      socket = connection;
      timer = setTimeout(retry, responseMs);
      connection.onmessage = event => {
        if (connection !== socket) return;
        if (event.data !== "pong") {
          try {
            const value = JSON.parse(String(event.data)) as SeaEvent;
            if (!Number.isSafeInteger(value.revision)) return;
            if (value.type === "sync" && !("fontId" in value)) {
              syncedAt ||= Date.now();
              canSync = value.canSync === true;
              advance(value.revision);
            } else if (value.type === "message" && !("glyphs" in value.message)) {
              advance(value.revision, value.message);
            } else return;
          } catch { retry(); return; }
        }
        if (!syncedAt || paused) return;
        if (Date.now() - syncedAt >= stableMs) failures = 0;
        clearTimeout(timer);
        timer = setTimeout(() => probe(false), heartbeatMs);
      };
      connection.onerror = () => { if (socket === connection) retry(); };
      connection.onclose = () => { if (socket === connection) retry(); };
    }

    // A hidden tab can keep receiving messages. Don't start new connections
    // or judge liveness using the time its timers spent suspended.
    function visibility() {
      const suspend = away || document.hidden || !navigator.onLine;
      if (!navigator.onLine || away) stop();
      if (suspend === paused) return;
      paused = suspend;
      clearTimeout(timer);
      if (paused) return;
      if (!socket || socket.readyState >= WebSocket.CLOSING) {
        stop();
        connect();
      } else if (!syncedAt) {
        timer = setTimeout(retry, responseMs);
      } else {
        probe(true);
        // Older deployments have no revision probe. Keep their HTTP fallback.
        if (!canSync && !loading) void refresh();
      }
    }
    const hide = () => { away = true; visibility(); };
    const show = () => { away = false; visibility(); };
    connect();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("offline", visibility);
    window.addEventListener("online", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      paused = true;
      stop();
      onPublish.current = () => {};
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("offline", visibility);
      window.removeEventListener("online", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [locale]);

  return { messages: room.messages, published: (result: SeaPublishResult) => onPublish.current(result) };
}
