/* Website services offered to EasyRPG game scripts. */
const createReplayService = (workId, ruleset, { endpoint = "/api/account/netplay-replays", token } = {}) => {
  const lists = new Map(), details = new Map(), recordings = new Map(), pending = new Map();
  const favoriteChanges = new Map();
  const lifetime = 60_000, frameBudget = 8 * 1024 * 1024;
  // At four frames per repeat the game advances up to 15 pages per second.
  const batchPages = 15, defaultPageSize = 5, maxLead = 10, maxPrefetch = 4;
  const batchStart = page => Math.floor(page / batchPages) * batchPages;
  // Keep a slow response useful for the next few turns, then halve its weight every 8s.
  let latency = 0, sampledAt = 0;
  const recentLatency = now => latency * 0.5 ** ((now - sampledAt) / 8000);
  let accountId, activeFilter, listSequence = 0;
  const groupKey = input => input.favorites ? "favorites" : input.scope ?? "legacy";
  const clear = () => {
    for (const cache of lists.values()) cache.invalid = true;
    lists.clear(); details.clear(); recordings.clear(); favoriteChanges.clear();
  };
  async function fetchReplay(input) {
    const response = await fetch(endpoint, {
      method: "POST", credentials: token ? "omit" : "same-origin",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ ...input, workId, ruleset }), signal: AbortSignal.timeout(10000),
      priority: input.priority ?? "auto",
    });
    if (!response.ok) {
      if (response.status === 401) { accountId = undefined; clear(); }
      return { error: response.status === 401 ? "sign_in" : "unavailable" };
    }
    const data = await response.json();
    if (accountId !== undefined && accountId !== data.accountId) clear();
    accountId = data.accountId;
    return data;
  }
  function once(key, load) {
    if (!pending.has(key)) {
      const promise = load().finally(() => {
        if (pending.get(key) === promise) pending.delete(key);
      });
      pending.set(key, promise);
    }
    return pending.get(key);
  }
  function remember(entry, at = Date.now()) {
    if (favoriteChanges.has(entry.id)) entry.favorite = favoriteChanges.get(entry.id);
    const previous = details.get(entry.id)?.data;
    if (previous && previous.revision !== entry.revision) recordings.delete(entry.id);
    details.delete(entry.id);
    details.set(entry.id, { data: entry, at });
    while (details.size > 3 * batchPages * defaultPageSize) details.delete(details.keys().next().value);
  }
  async function list(input, prefetch = false) {
    const filter = input.filter;
    const pageSize = filter ? 4 : defaultPageSize;
    const group = filter ? JSON.stringify([groupKey(input), filter.fighters, filter.version]) : groupKey(input);
    const now = Date.now();
    if (filter && !prefetch && activeFilter !== group) {
      // Keep only the first batch of each inactive filter, in most-recent order.
      const previous = lists.get(activeFilter);
      if (previous) {
        for (const start of previous.batches.keys()) if (start !== 0) previous.batches.delete(start);
      }
      activeFilter = group;
      const saved = lists.get(group);
      if (saved) {
        lists.delete(group);
        const first = saved.batches.get(0);
        if (first && now - first.at < lifetime) lists.set(group, saved);
        else saved.invalid = true;
      }
      const searches = [...lists.keys()].filter(key => lists.get(key).filtered);
      if (!lists.has(group) && searches.length >= 6) {
        lists.get(searches[0]).invalid = true;
        lists.delete(searches[0]);
      }
    }
    if (prefetch && (!lists.has(group) || (filter && activeFilter !== group))) return {};
    if (!lists.has(group)) lists.set(group, {
      filtered: !!filter, favorites: input.favorites,
      batches: new Map(), loading: new Map(), selected: input.page, id: ++listSequence,
      shownAt: 0, pageMs: 0, lead: 2,
    });
    const cache = lists.get(group);
    const page = input.page;
    // The first 60 unfiltered results are already in the 75-entry recent batch.
    if (filter && !filter.fighters.length && !filter.version && page === 0 && !cache.batches.size) {
      const recent = lists.get(groupKey(input));
      const first = recent?.batches.get(0);
      if (first?.total != null && now - first.at < lifetime) {
        cache.snapshot = recent.snapshot;
        cache.batches.set(0, { ...first, entries: first.entries.slice(0, batchPages * pageSize),
          pages: Math.ceil(first.total / pageSize) });
      }
    }
    if (!prefetch) {
      // Time spent waiting for the previous page isn't a slower key repeat.
      if (Math.abs(page - cache.selected) === 1 && cache.shownAt) cache.pageMs = now - cache.shownAt;
      cache.selected = page;
    }
    const batch = first => cache.batches.get(first) ?? once(`list:${group}:${cache.id}:${first}`, async () => {
      cache.loading.set(first, now);
      const data = await fetchReplay({
        ...input, operation: "list", page: first, pageCount: batchPages,
        snapshot: cache.snapshot, priority: prefetch ? "low" : "auto",
      }).finally(() => {
        cache.loading.delete(first);
        const end = Date.now();
        latency = Math.max(recentLatency(end), end - now);
        sampledAt = end;
      });
      if (data.error) return data;
      if (cache.invalid) return { error: "unavailable" };
      // Removing the last favorite of a batch can leave no row to supply a snapshot.
      if (data.entries.length) cache.snapshot = data.snapshot;
      const at = Date.now();
      data.entries.forEach(entry => remember(entry, at));
      if (filter && activeFilter !== group && first !== 0) return data;
      cache.batches.set(first, { entries: data.entries, pages: data.pages, total: data.total, at });
      const current = batchStart(cache.selected);
      for (const start of cache.batches.keys()) {
        if (Math.abs(start - current) > Math.max(2, cache.lead) * batchPages) cache.batches.delete(start);
      }
      return data;
    });
    if (prefetch) {
      // The filter bar sends a hint immediately, even when the player is
      // still choosing conditions. Start reading ahead once they browse.
      if (filter && cache.selected === 0) return {};
      // Include slow requests still in flight. Leave a second of slack for jitter.
      const current = batchStart(cache.selected);
      const visible = cache.batches.get(current);
      if (!visible) return {};
      const wait = Math.max(recentLatency(now), now - Math.min(now, ...cache.loading.values()));
      const batchMs = Math.max(1000, cache.pageMs * batchPages);
      cache.lead = cache.selected === 0 ? 1 : Math.min(maxLead, Math.ceil((wait + 1000) / batchMs));
      const step = Math.sign(page - cache.selected) * batchPages;
      const requests = [];
      for (let i = 1; i <= cache.lead && cache.loading.size < maxPrefetch; i++) {
        const start = current + i * step;
        if (start < 0 || start >= visible.pages) break;
        if (!cache.batches.has(start) && !cache.loading.has(start)) requests.push(batch(start));
      }
      const results = await Promise.all(requests);
      return results.find(result => result.error) ?? {};
    }
    const first = batchStart(page);
    const result = await batch(first);
    if (result.error) return result;
    if (page === cache.selected) cache.shownAt = Date.now();
    const offset = (page - first) * pageSize;
    return { entries: result.entries.slice(offset, offset + pageSize), pages: result.pages, total: result.total, more: page + 1 < result.pages };
  }
  async function detail(id) {
    const cached = details.get(id)?.data;
    if (cached?.start?.rng !== undefined) return { ...cached, version: 1 };
    return once(`detail:${id}`, async () => {
      const data = await fetchReplay({ operation: "detail", id });
      if (!data.error) remember(data);
      return data;
    });
  }
  async function frames(id, prefetch = false) {
    const summary = details.get(id)?.data;
    const cached = recordings.get(id);
    if (cached && (!summary || cached.revision === summary.revision)) {
      recordings.delete(id); recordings.set(id, cached);
      return { ...cached, ...summary, version: cached.version, start: cached.start, frames: cached.frames };
    }
    return once(`frames:${id}:${summary?.revision ?? ""}`, async () => {
      const data = await fetchReplay({ operation: "frames", id, priority: prefetch ? "low" : "auto" });
      if (data.error) return data;
      const { frames: inputs, ...entry } = data;
      remember(entry);
      recordings.delete(id); recordings.set(id, { ...data, ...entry });
      let bytes = 0;
      for (const recording of recordings.values())
        bytes += recording.frames.length * 8 + (recording.start.variables?.length ?? 0) * 16;
      while (recordings.size > 2 || bytes > frameBudget) {
        const key = recordings.keys().next().value, recording = recordings.get(key);
        bytes -= recording.frames.length * 8 + (recording.start.variables?.length ?? 0) * 16;
        recordings.delete(key);
      }
      return { ...data, ...entry, frames: inputs };
    });
  }
  return async (name, input) => {
    if (name === "gyokuro.switch") {
      self.postMessage({ type: "player-event", event: { type: "gyokuro-switch" } });
      return { data: {} };
    }
    if (name !== "netplay.replays") return { data: { error: "unavailable" } };
    let data;
    if (input.operation === "available" && input.includeOnline === true) return { data: await once("online", () => fetchReplay(input)) };
    if (input.operation === "available") {
      data = await once("available", () => fetchReplay(input));
      // Revalidate the account before serving cached personal data on room entry.
      if (!data.error) {
        favoriteChanges.clear();
        const now = Date.now();
        for (const [key, cache] of lists)
          if ([...cache.batches.values()].some(batch => now - batch.at >= lifetime)) {
            cache.invalid = true;
            lists.delete(key);
          }
        for (const [id, value] of details) if (now - value.at >= lifetime) details.delete(id);
      }
    } else if (input.operation === "list") data = await list(input);
    else if (input.operation === "detail") data = await detail(input.id);
    else if (input.operation === "frames") data = await frames(input.id);
    else if (input.operation === "prefetch") {
      const result = input.target === "list" ? await list(input, true) : await frames(input.id, true);
      data = result.error ? result : { prefetched: true };
    } else if (input.operation === "favorite") {
      data = await fetchReplay(input);
      if (!data.error) {
        favoriteChanges.set(input.id, data.favorite);
        for (const cache of lists.values()) for (const batch of cache.batches.values())
          for (const entry of batch.entries) if (entry.id === input.id) entry.favorite = data.favorite;
        const entry = details.get(input.id)?.data;
        if (entry) entry.favorite = data.favorite;
        const recording = recordings.get(input.id);
        if (recording) recording.favorite = data.favorite;
        for (const [group, cache] of lists) if (cache.favorites) {
          cache.invalid = true;
          lists.delete(group);
        }
      }
    } else data = { error: "unavailable" };
    const players = data.players ?? (data.entries ?? []).flatMap(entry => entry.players);
    return { data, avatars: players.map(player => player.avatar) };
  };
};

self.createEasyRpgGameServices = (workId, options) => {
  const services = new Map();
  return (name, input) => {
    const key = typeof input.ruleset === "string" && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(input.ruleset) ? input.ruleset : undefined;
    if (!services.has(key)) services.set(key, createReplayService(workId, key, options));
    return services.get(key)(name, input);
  };
};
