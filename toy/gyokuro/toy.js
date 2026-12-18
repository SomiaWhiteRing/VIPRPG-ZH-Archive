import config from "./config.js";
import { mountSurface } from "./surface.js";

const frame = document.createElement("iframe");
frame.title = "游戏画面";
frame.allow = "autoplay; fullscreen";
frame.src = new URL("./player.html", import.meta.url).href;
const channel = new BroadcastChannel(crypto.randomUUID());
let token;
const profile = {
  async authorize() {
    const identity = await readBilibiliProfile();
    if (!identity) return;
    token ??= await readToyCredential();
    const updated = await session(identity, "session", true);
    if (!updated.authorized) return;
    profile.identity = identity;
    channel.postMessage(updated);
    await sdk.setCloudStorage({ [permissionKey]: "on" }).catch(() => {});
  },
  async revoke() {
    const updated = await session(undefined, "revoke");
    profile.identity = undefined;
    channel.postMessage(updated);
    await sdk.setCloudStorage({ [permissionKey]: "off" }).catch(() => {});
  },
};
const frameReady = mountSurface(frame, profile);
const start = document.querySelector("#start");
const credentialKey = "gyokuro-netplay-v1";
const permissionKey = "gyokuro-profile-v1";
const api = new URL("/api/toy/gyokuro-netplay", config.siteOrigin);
const sdk = window.toy;
// Read the previous choice before the start gesture. Never request profile
// access automatically after the player has opted out in this Toy.
let optedOut = false;
if (sdk?.getCloudStorage) {
  start.disabled = true;
  void sdk.getCloudStorage([permissionKey]).then(saved => {
    optedOut = saved[permissionKey] === "off";
  }).catch(() => { optedOut = true; }).finally(() => { start.disabled = false; start.focus(); });
}

function setInsets({ safeArea }) {
  for (const edge of ["top", "right", "bottom", "left"]) {
    document.documentElement.style.setProperty("--container-safe-" + edge, safeArea[edge] + "px");
  }
}

async function readAvatar(avatar) {
  const face = new URL(avatar, "https://p0.hdslb.com");
  if (!/\.hdslb\.com$/.test(face.hostname)) return;
  const path = face.pathname.split("@")[0];
  const portrait = await fetch(`https://p0.hdslb.com${path}@192w_192h_1c.png`, {
    credentials: "omit", signal: AbortSignal.timeout(5000),
  });
  if (!portrait.ok) return;
  const image = await createImageBitmap(await portrait.blob());
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 192;
  canvas.getContext("2d").drawImage(image, 0, 0, 192, 192);
  image.close();
  return canvas.toDataURL("image/png").split(",")[1];
}

async function readBilibiliProfile() {
  // The first SDK call must stay in the trusted click handler.
  const { nickname, avatar, toyOpenId } = await sdk.getUserProfile();
  if (typeof nickname !== "string" || !nickname.trim()) return;
  return { nickname, toyOpenId, avatarPng: avatar ? await readAvatar(avatar).catch(() => undefined) : undefined };
}

async function readToyCredential() {
  const saved = await sdk.getCloudStorage([credentialKey]);
  if (/^[A-Za-z0-9_-]{43}$/.test(saved[credentialKey])) return saved[credentialKey];
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await sdk.setCloudStorage({ [credentialKey]: token });
  return token;
}

async function session(identity, operation = "session", authorize = false) {
  const { nickname, toyOpenId, avatarPng } = identity ?? {};
  let avatarHash;
  if (avatarPng) {
    const bytes = Uint8Array.from(atob(avatarPng), char => char.charCodeAt(0));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    avatarHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }
  const send = png => fetch(api, {
    method: "POST", credentials: "omit", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ operation, archiveVersionId: config.archiveVersionId, authorize,
      nickname, toyOpenId, avatarHash, avatarPng: png }),
  });
  const response = await send();
  if (!response.ok) throw new Error(`Toy session failed (${response.status})`);
  let data = await response.json();
  if (data.needsAvatar && avatarPng) {
    const upload = await send(avatarPng);
    if (!upload.ok) throw new Error("Toy portrait upload failed");
    data = await upload.json();
  }
  // Never enter an older shared room with a different battle ruleset.
  if (data.workId !== config.workId || !data.netplayEndpoint ||
      data.netplaySpaces?.[config.defaultSlot] !== data.netplayEndpoint) {
    throw new Error("Toy session does not match the packaged ruleset");
  }
  return { ...data, token };
}

async function startSession() {
  if (!sdk) return;
  const [identity, credential] = await Promise.all([
    optedOut ? undefined : readBilibiliProfile().catch(() => undefined),
    readToyCredential().catch(() => undefined),
  ]);
  token = credential;
  const startup = await session(token ? identity : undefined);
  if (startup.authorized) profile.identity = identity;
  return startup;
}

async function launch() {
  start.disabled = true;
  const online = startSession().catch(error => { console.warn(error); });
  const [startup, game] = await Promise.all([online, fetch(new URL("./game.data", import.meta.url)), frameReady]);
  if (!game.ok) throw new Error(`Toy archive failed (${game.status})`);
  const packages = [{ blob: await game.blob(), metadata: config.game }];
  const view = frame.contentWindow;
  if (!view?.createEasyRpgPlayer) throw new Error("Toy player frame is not ready");
  await view.createEasyRpgPlayer({
    workId: config.workId,
    netplayEndpoint: startup?.netplayEndpoint,
    netplaySpaces: startup?.netplaySpaces,
    recordingMaps: config.recordingMaps,
    runtimeBase: "./runtime/",
    storage: {
      module: new URL("./runtime/toy-storage.js", import.meta.url).href,
      data: { packages, channelName: channel.name, endpoint: api.href, token: startup?.token },
    },
    arguments: config.arguments,
    gameServices: startup && "toy-replays.js",
    onError: console.error,
    onExit: () => location.reload(),
  });
  start.hidden = true;
}

async function configureContainer() {
  if (await sdk.isSupport("onContainerChange")) {
    const off = sdk.onContainerChange(setInsets);
    window.addEventListener("pagehide", off, { once: true });
  }
  if (await sdk.isSupport("setContainerMode")) {
    await sdk.setContainerMode({ orientation: "landscape", immersive: true });
  }
}
if (sdk?.isSupport) void configureContainer().catch(() => {});
start.addEventListener("click", () => void launch().catch(error => {
  console.error(error);
  frame.addEventListener("load", () => { start.hidden = start.disabled = false; }, { once: true });
  frame.src = frame.src;
}));
start.focus();
