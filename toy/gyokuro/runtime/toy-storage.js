const fetchAsset = self.fetch.bind(self);

// Kai captures the initial endpoint in each ruleset. Update active sockets
// in place and substitute the new signed path for reconnects and HTTP polling.
function bindToySession(channelName) {
  const channel = new BroadcastChannel(channelName);
  const paths = new Map();
  const sockets = new Set();
  const pattern = /^(\/api\/netplay\/v1\/\d+\/(?:auto\/|direct\/|turn443\/|turn\/)?)identity\/[^/]+\//;
  function currentUrl(resource) {
    const url = new URL(resource);
    url.pathname = url.pathname.replace(pattern, (original, pool) =>
      paths.get(url.host + pool) ?? original);
    return url;
  }
  self.WebSocket = class extends WebSocket {
    constructor(resource, ...args) {
      super(currentUrl(resource), ...args);
      sockets.add(this);
      this.addEventListener("close", () => sockets.delete(this), { once: true });
    }
  };
  channel.onmessage = ({ data }) => {
    self.toyGyokuroReplay.token = data.token;
    self.resetToyReplays?.();
    for (const endpoint of Object.values(data.netplaySpaces)) {
      const url = new URL(endpoint);
      const match = pattern.exec(url.pathname);
      if (match) paths.set(url.host + match[1], url.pathname);
    }
    for (const socket of sockets) {
      const refresh = () => {
        const url = currentUrl(socket.url);
        const match = pattern.exec(url.pathname);
        if (match && socket.readyState === WebSocket.OPEN)
          socket.send("toy:profile:" + match[0] + "rooms");
      };
      if (socket.readyState === WebSocket.CONNECTING) socket.addEventListener("open", refresh, { once: true });
      else refresh();
    }
  };
  return currentUrl;
}

self.easyRpgStorage = {
  packages(data) {
    self.toyGyokuroReplay = { endpoint: data.endpoint, token: data.token };
    const currentUrl = bindToySession(data.channelName);
    self.fetch = (resource, options) => {
      // Kai's recording outbox uses a site-relative path. Keep its grants and retry logic.
      if (resource === "/api/netplay-recordings/upload") {
        return fetchAsset(`${data.endpoint}/recording`, { ...options, credentials: "omit" });
      }
      if (resource instanceof URL && resource.origin === self.location.origin) {
        if (resource.pathname === "/icon/alex.png") return fetchAsset(new URL("alex.png", self.location.href), options);
        if (resource.pathname.startsWith("/api/toy/gyokuro-netplay/portrait/"))
          return fetchAsset(new URL(resource.pathname, data.endpoint), { ...options, credentials: "omit" });
        const avatar = /^\/api\/media\/blobs\/([0-9a-f]{64})$/.exec(resource.pathname);
        if (avatar) return fetchAsset(`${data.endpoint}/avatar/${avatar[1]}`, { ...options, credentials: "omit" });
      }
      return fetchAsset(resource instanceof URL ? currentUrl(resource) : resource, options);
    };
    return data.packages;
  },
  mountSaves(FS, paths) {
    for (const path of paths) FS.mount(FS.filesystems.IDBFS, {}, path);
  },
  movieUrl() {},
};
