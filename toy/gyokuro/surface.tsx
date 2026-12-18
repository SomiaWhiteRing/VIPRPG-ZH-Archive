import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { RectangleHorizontal, RectangleVertical, UserRound, X, Plus, Check, TvMinimal } from "lucide-react";
import * as Dialog from "@/app/components/ui/dialog";
import { Button } from "@/app/components/ui/button";
import { WebPlaySurface } from "@/app/play/[workId]/web-play-surface";
import { actionDefaults, defaultControlLayouts, useWebPlayControlsPreferences } from "@/app/play/[workId]/web-play-controls-preferences";
import { createPlayerButtons } from "@/app/play/[workId]/web-play-keyboard-keys";
import type { PlayerSession } from "@/app/play/[workId]/web-play-player";
import { useMessages } from "@/lib/i18n/react";
import "./surface.css";

function defaults(orientation: "portrait" | "landscape") {
  const layout = defaultControlLayouts[orientation];
  return { ...layout, actionKeys: actionDefaults,
    buttons: { ...layout.buttons, shift: { ...layout.buttons.shift, visible: true } } };
}
const layouts = { portrait: defaults("portrait"), landscape: defaults("landscape") };

type Profile = {
  identity?: { nickname: string; avatarPng?: string };
  authorize: () => Promise<void>;
  revoke: () => Promise<void>;
};
type Author = { mid?: string | number; nickname?: string; avatar?: string; face?: string };
type Result<T> = { status: string; data?: T };
type ToyWindow = Window & {
  toy?: {
    getUserProfile?: () => Promise<unknown>;
    getAuthorProfile(): Promise<Result<Author>>;
    getAuthorRelation(): Promise<Result<{ isFollowing: boolean }>>;
    navigate(target: { type: "space"; id: string }): Promise<void>;
  };
  __TOY_META__?: { author_mid?: number };
};

function ProfileButton({ profile, frame }: { profile: Profile; frame: HTMLIFrameElement }) {
  const [open, setOpen] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [author, setAuthor] = useState<Author>();
  const [following, setFollowing] = useState<boolean>();
  const { toy, __TOY_META__ } = window as ToyWindow;
  const mid = String(author?.mid ?? __TOY_META__?.author_mid ?? "");
  useEffect(() => {
    if (!open || !toy) return;
    let active = true;
    void toy.getAuthorProfile?.().then(result => {
      if (active && result.status === "ok") setAuthor(result.data);
    }).catch(() => {});
    const refresh = () => {
      if (document.hidden) return;
      void toy.getAuthorRelation?.().then(result => {
        if (active) setFollowing(result.status === "ok" ? result.data?.isFollowing : undefined);
      }).catch(() => { if (active) setFollowing(undefined); });
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [open, toy]);

  const { identity } = profile;
  const avatar = (author?.avatar || author?.face)?.replace(/^(?:http:)?\/\//, "https://");
  const canVisit = Boolean(toy?.navigate && /^[1-9]\d*$/.test(mid));
  const visitAuthor = () => void toy?.navigate({ type: "space", id: mid }).catch(() => setFollowing(undefined));
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild>
      <Button aria-label="用户信息" title="用户信息" size="icon" type="button" variant="outline"
        className="border-white/35 bg-black/65 text-white hover:border-white hover:bg-black/80 hover:text-white">
        <UserRound aria-hidden />
      </Button>
    </Dialog.Trigger>
    <Dialog.Portal container={document.getElementById("web-player-surface")}>
      <Dialog.Overlay className="absolute" />
      <Dialog.Content className="absolute left-1/2 top-1/2 max-h-[calc(100%-2rem)] w-[min(22rem,92%)] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-2xl border-0 bg-white text-[#18191c] shadow-xl"
        onCloseAutoFocus={event => { event.preventDefault(); frame.contentDocument?.querySelector("canvas")?.focus(); }}>
        <Dialog.Close asChild>
          <Button aria-label="关闭" className="absolute right-2 top-2 rounded-full text-[#61666d] hover:bg-black/5 hover:text-[#18191c] [&_svg]:size-5" size="icon" type="button" variant="ghost"><X aria-hidden /></Button>
        </Dialog.Close>
        <div className="flex items-center gap-3 bg-linear-to-br from-[#e3f6ff] via-[#f5fbff] to-white py-5 pl-5 pr-12">
          {identity?.avatarPng
            ? <img alt="" className="size-14 shrink-0 rounded-full object-cover ring-2 ring-white" src={"data:image/png;base64," + identity.avatarPng} />
            : <UserRound className="size-14 shrink-0 rounded-full bg-white p-3 text-[#00aeec]" aria-hidden />}
          <div className="min-w-0 flex-1">
            <Dialog.Title className="truncate text-base">{identity?.nickname ?? "访客"}</Dialog.Title>
            <Dialog.Description aria-live="polite" className="mt-1 text-xs text-[#61666d]">{identity ? "B站资料已授权" : "未获取B站资料"}</Dialog.Description>
          </div>
          {toy?.getUserProfile && (
            <Button type="button" size="sm" disabled={authorizing}
              className="min-h-8 rounded-full bg-[#00aeec] px-3.5 text-white shadow-none hover:bg-[#00a1d6]"
              onClick={() => {
                setAuthorizing(true);
                void (identity ? profile.revoke() : profile.authorize()).catch(() => undefined).finally(() => setAuthorizing(false));
              }}>
              {authorizing ? "处理中…" : identity ? "停用资料" : "授权B站资料"}
            </Button>
          )}
        </div>
        <div className="mx-4 flex items-center gap-2 border-t border-[#f1f2f3] py-3.5">
          <button type="button" disabled={!canVisit} onClick={visitAuthor} aria-label={`打开${author?.nickname ?? "UP主"}的主页`}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg text-left text-sm font-medium enabled:hover:text-[#00aeec] disabled:cursor-default">
            <span className="relative grid size-11 shrink-0 place-items-center overflow-hidden rounded-full bg-[#fff0f5] text-[#fb7299]">
              <TvMinimal aria-hidden className="size-5" />
              {avatar && <img key={avatar} alt="" className="absolute inset-0 size-full object-cover" referrerPolicy="no-referrer"
                src={avatar} onError={event => { event.currentTarget.hidden = true; }} />}
            </span>
            <span className="shrink-0 rounded-[3px] border border-[#fb7299] px-0.5 text-[10px] font-bold leading-3 text-[#fb7299]">UP</span>
            <span className="truncate">{author?.nickname ?? "创作者"}</span>
          </button>
          <Button size="sm" type="button" disabled={!canVisit} onClick={visitAuthor}
            className="min-h-8 gap-1 rounded-full bg-[#00aeec] px-3.5 text-white shadow-none hover:bg-[#00a1d6] data-[following=true]:bg-[#f1f2f3] data-[following=true]:text-[#61666d]"
            data-following={following}>
            {following ? <><Check aria-hidden />已关注</> : <><Plus aria-hidden />关注</>}
          </Button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

type Props = { profile: Profile; frame: HTMLIFrameElement; onMount: () => void };
function ToySurface({ frame, profile, onMount }: Props) {
  const t = useMessages();
  const { preferences, setOrientation, saveLayout, setTouchEnabled } = useWebPlayControlsPreferences(layouts);
  const { orientation, touchEnabled } = preferences;
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Pick<PlayerSession, "ready" | "setButtonPressed"> | null>(null);
  const [mobile, setMobile] = useState(false);
  const [portrait, setPortrait] = useState(false);
  useEffect(() => {
    const update = () => {
      setMobile(matchMedia("(any-pointer: coarse), (hover: none)").matches);
      setPortrait(innerHeight > innerWidth);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    const { setButtonPressed, releaseButtons } = createPlayerButtons(frame, lifetime.signal);
    const ready = new Promise<void>(resolve => frame.addEventListener("load", () => {
      resolve();
      onMount();
    }, { once: true, signal: lifetime.signal }));
    player.current = { ready, setButtonPressed };
    host.current!.appendChild(frame);
    return () => { releaseButtons(); lifetime.abort(); };
  }, [frame, onMount]);

  const rotation = !mobile ? 0 : portrait && orientation === "landscape" ? 90
    : !portrait && orientation === "portrait" ? -90 : 0;
  const next = orientation === "portrait" ? "landscape" : "portrait";
  const title = t(next === "landscape" ? "play.install.landscape" : "play.install.portrait");
  return <WebPlaySurface
    mobile={mobile} immersive orientation={orientation} rotation={rotation}
    layout={preferences.layouts[orientation]} resetLayout={layouts[orientation]}
    onSaveLayout={saveLayout} touchEnabled={touchEnabled} onTouchEnabledChange={setTouchEnabled}
    playerRef={player} playerHostRef={host} captureDisabled onCaptureScreenshot={() => {}}
    placeholder={null} feedback={null}
    toolbar={<><ProfileButton frame={frame} profile={profile} />{mobile && <Button aria-label={title} title={title}
      className="border-white/35 bg-black/65 text-white hover:border-white hover:bg-black/80 hover:text-white"
      size="icon" type="button" variant="outline" onClick={() => setOrientation(next)}>
      {next === "landscape" ? <RectangleHorizontal aria-hidden /> : <RectangleVertical aria-hidden />}
    </Button>}</>}
  />;
}

export function mountSurface(frame: HTMLIFrameElement, profile: Profile) {
  const root = createRoot(document.querySelector("#surface")!);
  return new Promise<void>(resolve => root.render(<ToySurface frame={frame} profile={profile} onMount={resolve} />));
}
