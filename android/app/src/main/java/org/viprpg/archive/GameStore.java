package org.viprpg.archive;

import android.content.Context;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.provider.DocumentsContract;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.AtomicFile;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import java.util.zip.CRC32;
import org.json.*;

/** Durable task journal is private; installed resources and completion records live in the selected tree. */
final class GameStore {
    private static GameStore instance;
    static synchronized GameStore get(Context context) { if (instance == null) instance = new GameStore(context.getApplicationContext()); return instance; }
    final LocalStorage storage;
    final Context context;
    private final AtomicFile journal;
    private JSONArray tasks;
    private final Set<JSONObject> active = Collections.newSetFromMap(new IdentityHashMap<>());
    volatile String playingKey;
    volatile Runnable changed;
    volatile java.util.function.Consumer<JSONObject> progress;
    private GameStore(Context context) {
        this.context = context; storage = new LocalStorage(context);
        journal = new AtomicFile(new File(context.getFilesDir(), "private-install-tasks.json"));
        try (InputStream in = journal.openRead()) { tasks = new JSONArray(new String(readStream(in, 8 * 1024 * 1024), StandardCharsets.UTF_8)); }
        catch (Exception missing) { tasks = new JSONArray(); }
        for (int i = 0; i < tasks.length(); i++) { JSONObject task = tasks.optJSONObject(i); if (task != null) { if ("installing".equals(task.optString("status")) || task.optBoolean("resumeRequested")) put(task, "status", "created"); task.remove("resumeRequested"); put(task, "bytesPerSecond", 0); } }
    }
    static void put(JSONObject object, String key, Object value) { try { object.put(key, value); } catch (JSONException impossible) { throw new IllegalArgumentException(impossible); } }
    synchronized void persist() throws IOException {
        FileOutputStream out = journal.startWrite();
        try { out.write(tasks.toString().getBytes(StandardCharsets.UTF_8)); journal.finishWrite(out); }
        catch (Exception e) { journal.failWrite(out); throw new IOException("任务状态保存失败。", e); }
        Runnable callback = changed; if (callback != null) callback.run();
        if (progress != null) for (int i = 0; i < tasks.length(); i++) {
            JSONObject task = tasks.optJSONObject(i); if ("installing".equals(task.optString("status"))) { progress.accept(task); break; }
        }
    }
    synchronized JSONObject find(long id) { for (int i = 0; i < tasks.length(); i++) if (tasks.optJSONObject(i).optLong("archiveVersionId") == id) return tasks.optJSONObject(i); return null; }
    synchronized JSONObject enqueue(long id) throws Exception { return enqueue(id, null); }
    synchronized JSONObject enqueue(long id, JSONObject preview) throws Exception {
        if (id <= 0) throw new IOException("版本编号无效。");
        if (!storage.ready()) throw new IOException("应用存储不可用，请检查剩余空间。");
        JSONObject task = find(id);
        if (task != null && active.contains(task) && "deleted".equals(task.optString("status"))) throw new IOException("正在取消上次安装，请稍后重试。");
        if (task != null && ("ready".equals(task.optString("status")) || "created".equals(task.optString("status")) || "installing".equals(task.optString("status")))) return task;
        if (task == null) { task = new JSONObject().put("archiveVersionId", id).put("playKey", "native-" + id).put("title", "版本 " + id); tasks.put(task); }
        if ("deleted".equals(task.optString("status"))) {
            task.put("downloadedBytes", 0).put("downloadBytesTotal", 0).remove("readyAt");
        }
        if (preview != null) {
            String hash = preview.optString("coverBlobSha256");
            if (hash.matches("[a-f0-9]{64}")) task.put("coverBlobSha256", hash);
            String data = preview.optString("coverDataUrl");
            if (hash.matches("[a-f0-9]{64}") && data.startsWith("data:image/jpeg;base64,") && data.length() <= 200000) {
                try {
                    byte[] image = android.util.Base64.decode(data.substring(data.indexOf(',') + 1), android.util.Base64.DEFAULT);
                    android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options(); bounds.inJustDecodeBounds = true;
                    android.graphics.BitmapFactory.decodeByteArray(image, 0, image.length, bounds);
                    if (bounds.outWidth > 0 && bounds.outHeight > 0 && bounds.outWidth <= 256 && bounds.outHeight <= 256)
                        try (FileOutputStream out = new FileOutputStream(new File(context.getCacheDir(), "cover-" + hash + ".jpg"))) { out.write(image); }
                } catch (Exception invalidPreview) { android.util.Log.w("GameStore", "Invalid cover preview", invalidPreview); }
            }
            String title = preview.optString("title"); if (!title.isEmpty() && title.length() <= 500) task.put("title", title);
            if (preview.optLong("workId") > 0) task.put("workId", preview.getLong("workId"));
        }
        if (active.contains(task)) { task.put("resumeRequested", true); persist(); return task; }
        task.put("status", "created").put("error", JSONObject.NULL).put("installedBytes", 0).put("bytesPerSecond", 0)
            .put("updatedAt", Instant.now().toString()); persist(); return task;
    }
    synchronized void toggleDownload(String key) throws Exception {
        JSONObject task = byKey(key); String status = task.optString("status");
        task.remove("waitingForUnmetered");
        if ("ready".equals(status) || "deleted".equals(status)) return;
        if ("created".equals(status) || "installing".equals(status)) {
            task.put("status", "paused").put("bytesPerSecond", 0).remove("resumeRequested"); persist();
        } else {
            if (task.has("updateFrom")) task.put("allowMeteredUpdate", !automaticUpdateNetwork());
            enqueue(task.getLong("archiveVersionId"));
        }
    }
    synchronized JSONObject next() { for (int i = 0; i < tasks.length(); i++) if ("created".equals(tasks.optJSONObject(i).optString("status"))) return tasks.optJSONObject(i); return null; }
    synchronized boolean busy() { return next() != null || !active.isEmpty(); }
    synchronized boolean writing() { return !active.isEmpty(); }
    synchronized void begin(JSONObject task) { active.add(task); }
    synchronized void finish(JSONObject task) {
        active.remove(task);
        if ("paused".equals(task.optString("status")) && task.optBoolean("resumeRequested")) {
            task.remove("resumeRequested"); put(task, "status", "created");
            try { persist(); } catch (IOException ignored) { }
        }
        if ("deleted".equals(task.optString("status"))) try { delete(task.getString("playKey")); } catch (Exception ignored) { }
    }
    synchronized void update(JSONObject task, String status, String error) throws Exception {
        if ("deleted".equals(task.optString("status")) || "paused".equals(task.optString("status"))) return;
        task.put("bytesPerSecond", 0).put("status", status).put("error", error == null ? JSONObject.NULL : error).put("updatedAt", Instant.now().toString()); persist();
    }
    synchronized void check(JSONObject task) throws IOException {
        if (task.has("updateFrom") && !task.optBoolean("allowMeteredUpdate") && !automaticUpdateNetwork()
            && Arrays.asList("created", "installing").contains(task.optString("status"))) {
            put(task, "status", "paused"); put(task, "waitingForUnmetered", true); put(task, "bytesPerSecond", 0); persist();
        }
        if (Thread.currentThread().isInterrupted() || "deleted".equals(task.optString("status")) || "paused".equals(task.optString("status"))) throw new IOException("安装已取消。");
    }

    private boolean automaticUpdateNetwork() {
        ConnectivityManager connectivity = context.getSystemService(ConnectivityManager.class);
        NetworkCapabilities network = connectivity.getNetworkCapabilities(connectivity.getActiveNetwork());
        return network != null && network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            && !network.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
            && network.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    }
    synchronized String snapshot() throws Exception {
        JSONArray rows = new JSONArray(); long usage = 0;
        for (int i = 0; i < tasks.length(); i++) { JSONObject task = tasks.getJSONObject(i); if (!"deleted".equals(task.optString("status"))) { rows.put(task); usage += task.optLong("installedBytes"); } }
        return new JSONObject().put("items", rows).put("usage", usage).toString();
    }

    // Keep a native library row anchored to the original install as its archive changes.
    synchronized JSONObject librarySnapshot() throws JSONException {
        Map<String, JSONObject> byKey = new LinkedHashMap<>();
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject task = tasks.getJSONObject(i);
            byKey.put(task.getString("playKey"), task);
        }
        Map<String, List<JSONObject>> groups = new HashMap<>();
        long usage = 0;
        for (Map.Entry<String, JSONObject> item : byKey.entrySet()) {
            JSONObject task = item.getValue();
            if ("deleted".equals(task.optString("status"))) continue;
            usage += task.optLong("installedBytes");
            String anchor = item.getKey();
            List<String> path = new ArrayList<>();
            while (!path.contains(anchor)) {
                path.add(anchor);
                String previous = byKey.get(anchor).optString("updateFrom");
                if (!byKey.containsKey(previous)) break;
                anchor = previous;
            }
            anchor = Collections.min(path.subList(path.indexOf(anchor), path.size()));
            groups.computeIfAbsent(anchor, key -> new ArrayList<>()).add(task);
        }
        JSONArray rows = new JSONArray();
        for (String key : byKey.keySet()) {
            List<JSONObject> group = groups.get(key);
            if (group == null) continue;
            group.sort(Comparator.comparing((JSONObject task) -> task.optString("updatedAt")).reversed());
            JSONObject task = group.get(0);
            JSONObject installed = null;
            JSONArray taskKeys = new JSONArray();
            for (JSONObject version : group) {
                taskKeys.put(version.getString("playKey"));
                if (installed == null && "ready".equals(version.optString("status"))) installed = version;
            }
            JSONObject display = installed == null ? task : installed;
            JSONObject row = new JSONObject(task.toString());
            row.put("libraryKey", key).put("taskKeys", taskKeys).put("installed", installed != null)
                .put("coverKey", display.getString("playKey")).put("coverBlobSha256", display.optString("coverBlobSha256"))
                .put("title", display.getString("title")).put("installedBytes", display.optLong("installedBytes"))
                .put("lastPlayedAt", display.optString("lastPlayedAt"))
                .put("libraryReadyAt", byKey.get(key).optString("readyAt", display.optString("readyAt", display.optString("updatedAt"))));
            rows.put(row);
        }
        return new JSONObject().put("items", rows).put("usage", usage);
    }

    synchronized void reconcile() throws Exception {
        if (busy()) return;
        Map<String, Uri> folders = storage.children(storage.directory("games"));
        for (int i = 0; i < tasks.length(); i++) { JSONObject task = tasks.getJSONObject(i); if ("ready".equals(task.optString("status"))) task.put("status", "failed").put("error", "游戏目录不可用，请重新安装。"); }
        for (Map.Entry<String, Uri> entry : folders.entrySet()) {
            if (!entry.getKey().matches("[1-9][0-9]*")) continue;
            try {
                JSONObject installed = storage.json(storage.child(entry.getValue(), "installation.json", "application/json", false));
                if (!"ready".equals(installed.optString("status")) || !installed.optString("playKey").equals("native-" + installed.optLong("archiveVersionId"))) continue;
                if (storage.child(entry.getValue(), "game.zip", "application/zip", false) == null || storage.child(entry.getValue(), "index.json", "application/json", false) == null) continue;
                long id = installed.getLong("archiveVersionId"); if (!entry.getKey().equals(Long.toString(id))) continue;
                JSONObject old = find(id);
                if (old != null && "deleted".equals(old.optString("status"))) {
                    storage.delete(entry.getValue()); continue;
                }
                if (old != null && old.has("lastPlayedAt")) installed.put("lastPlayedAt", old.get("lastPlayedAt"));
                if (old != null) { for (int i = 0; i < tasks.length(); i++) if (tasks.getJSONObject(i) == old) tasks.put(i, installed); }
                else tasks.put(installed);
            } catch (Exception incomplete) { /* Incomplete folders are never published as installed games. */ }
        }
        persist();
    }
    synchronized void delete(String key) throws Exception {
        if (key.equals(playingKey)) throw new IOException("请先退出游戏。");
        JSONObject task = byKey(key); task.put("status", "deleted").remove("resumeRequested"); task.remove("lastPlayedAt"); persist();
        if (active.contains(task)) return; // The writer cleans up after it observes cancellation.
        try {
            Uri folder = folder(task, false);
            if (folder != null) requireManaged(folder, task);
            if (folder != null && !storage.delete(folder)) throw new IOException("游戏文件未删除。");
        } catch (Exception e) { task.put("status", "failed").put("error", "删除失败：" + e.getMessage()); persist(); throw e; }
        File partial = new File(context.getCacheDir(), "game-" + task.getLong("archiveVersionId") + ".part"); partial.delete();
        new File(context.getCacheDir(), "game-" + task.getLong("archiveVersionId") + ".delta").delete();
    }
    synchronized JSONObject byKey(String key) throws Exception {
        for (int i = 0; i < tasks.length(); i++) if (key.equals(tasks.getJSONObject(i).optString("playKey"))) return tasks.getJSONObject(i);
        throw new IOException("游戏不存在。");
    }
    synchronized JSONObject deltaBase(long workId, String targetKey) throws JSONException {
        for (int i = tasks.length() - 1; i >= 0; i--) {
            JSONObject task = tasks.getJSONObject(i);
            if (task.optLong("workId") == workId && !targetKey.equals(task.optString("playKey")) && "ready".equals(task.optString("status")))
                return new JSONObject(task.toString());
        }
        return null;
    }
    Uri folder(JSONObject task, boolean create) throws Exception { return storage.child(storage.directory("games"), Long.toString(task.getLong("archiveVersionId")), DocumentsContract.Document.MIME_TYPE_DIR, create); }
    private void requireManaged(Uri folder, JSONObject task) throws Exception {
        Map<String, Uri> children = storage.children(folder);
        if (children.isEmpty()) return;
        for (String name : new String[]{"installation.json", ".viprpg-install.json"}) {
            Uri record = children.get(name); if (record == null) continue;
            try {
                JSONObject owner = storage.json(record);
                if (owner.optLong("archiveVersionId") == task.getLong("archiveVersionId") && task.getString("playKey").equals(owner.optString("playKey"))) return;
            } catch (Exception invalidMarker) { }
        }
        throw new IOException("安装记录损坏，无法覆盖现有游戏文件。");
    }
    synchronized String reservePlay(String target, String fallback) throws Exception {
        if (playingKey != null) return null;
        if (!"ready".equals(byKey(target).optString("status"))) target = fallback;
        if (target == null || !"ready".equals(byKey(target).optString("status"))) return null;
        // Keep the selected archive available until the WebView starts reading it.
        playingKey = target;
        return target;
    }

    synchronized JSONObject start(String key) throws Exception {
        if (playingKey != null && !playingKey.equals(key)) throw new IOException("请先退出当前游戏。");
        JSONObject task = byKey(key);
        if (!"ready".equals(task.optString("status"))) throw new IOException("游戏尚未安装完成。");
        storage.root(); playingKey = key; task.put("lastPlayedAt", Instant.now().toString()); persist(); return new JSONObject(task.toString());
    }

    void checkUpdates() {
        Map<Long, String> installed = new LinkedHashMap<>();
        synchronized (this) {
            if (playingKey != null) return;
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject task = tasks.optJSONObject(i);
                if ("ready".equals(task.optString("status")) && task.optLong("workId") > 0)
                    installed.put(task.optLong("workId"), task.optString("playKey"));
            }
        }
        List<Long> ids = new ArrayList<>(installed.keySet());
        for (int start = 0; start < ids.size(); start += 100) {
            if (Thread.currentThread().isInterrupted() || playingKey != null) return;
            try {
                String values = new JSONArray(ids.subList(start, Math.min(start + 100, ids.size()))).join(",");
                HttpURLConnection request = connect("/api/works/local-library?ids=" + values, 0);
                request.setConnectTimeout(5000); request.setReadTimeout(5000); request.setUseCaches(false);
                JSONArray works;
                try {
                    if (request.getResponseCode() != 200) return;
                    try (InputStream input = request.getInputStream()) {
                        works = new JSONObject(new String(readStream(input, 1048576), StandardCharsets.UTF_8)).getJSONArray("works");
                    }
                } finally { request.disconnect(); }
                for (int i = 0; i < works.length(); i++) {
                    if (Thread.currentThread().isInterrupted() || playingKey != null) return;
                    JSONObject work = works.getJSONObject(i);
                    String key = installed.get(work.getLong("workId"));
                    long current = work.optLong("currentArchiveVersionId");
                    if (key == null || current <= 0) continue;
                    synchronized (this) {
                        JSONObject source = byKey(key);
                        if (source.getLong("archiveVersionId") == current) { removeUpdatedSource(source); continue; }
                    }
                    checkUpdate(key);
                }
            } catch (Exception unavailable) { android.util.Log.w("GameStore", "Game update list unavailable", unavailable); }
        }
    }

    String checkUpdate(String key) {
        try {
            JSONObject source;
            synchronized (this) {
                if (playingKey != null) return key;
                source = new JSONObject(byKey(key).toString());
            }
            long workId = source.optLong("workId");
            if (workId <= 0) return key;
            ConnectivityManager connectivity = context.getSystemService(ConnectivityManager.class);
            NetworkCapabilities network = connectivity.getNetworkCapabilities(connectivity.getActiveNetwork());
            if (network == null || !network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return key;
            boolean automatic = automaticUpdateNetwork();
            HttpURLConnection request = connect("/api/works/" + workId + "/web-play", 0);
            request.setConnectTimeout(5000); request.setReadTimeout(5000); request.setUseCaches(false);
            JSONObject metadata;
            try {
                if (request.getResponseCode() != 200) return key;
                try (InputStream input = request.getInputStream()) {
                    metadata = new JSONObject(new String(readStream(input, 1048576), StandardCharsets.UTF_8));
                }
            } finally { request.disconnect(); }
            long id = metadata.getLong("archiveVersionId");
            if (id <= 0 || metadata.getLong("workId") != workId) return key;
            synchronized (this) {
                if (playingKey != null) return key;
                JSONObject target = find(id);
                if (id != source.getLong("archiveVersionId") && (target == null ||
                    Arrays.asList("failed", "deleted").contains(target.optString("status")))) {
                    target = enqueue(id, metadata);
                    target.put("updateFrom", key);
                    target.remove("allowMeteredUpdate");
                    target.remove("waitingForUnmetered");
                    if (source.has("lastPlayedAt")) target.put("lastPlayedAt", source.get("lastPlayedAt"));
                    if (!automatic) target.put("status", "paused").put("waitingForUnmetered", true);
                    persist();
                } else if (target != null && target.optBoolean("waitingForUnmetered") && automatic) {
                    target.remove("waitingForUnmetered");
                    enqueue(id);
                }
                if (target == null) return key;
                removeUpdatedSource(target);
                return target.getString("playKey");
            }
        } catch (Exception unavailable) {
            android.util.Log.w("GameStore", "Game update check unavailable", unavailable);
            return key;
        }
    }

    private synchronized void removeUpdatedSource(JSONObject target) {
        String sourceKey = target.optString("updateFrom");
        if (!"ready".equals(target.optString("status")) || sourceKey.isEmpty() || sourceKey.equals(playingKey)) return;
        try {
            JSONObject source = byKey(sourceKey);
            if ("ready".equals(source.optString("status"))) delete(sourceKey);
        } catch (Exception retained) { android.util.Log.w("GameStore", "Previous game resources retained", retained); }
    }
    HttpURLConnection connect(String path, long offset) throws Exception {
        URI url = new URI(BuildConfig.SITE_ORIGIN).resolve(path);
        URI origin = new URI(BuildConfig.SITE_ORIGIN);
        if (!"https".equals(url.getScheme()) || !origin.getHost().equals(url.getHost()) || url.getPort() != -1 || url.getUserInfo() != null) throw new IOException("下载地址无效。");
        HttpURLConnection connection = (HttpURLConnection) url.toURL().openConnection();
        connection.setInstanceFollowRedirects(false); connection.setConnectTimeout(20000); connection.setReadTimeout(30000); connection.setRequestProperty("Accept-Encoding", "identity");
        String cookies = android.webkit.CookieManager.getInstance().getCookie(url.toString());
        if (cookies != null && !cookies.isEmpty()) connection.setRequestProperty("Cookie", cookies);
        if (offset > 0) connection.setRequestProperty("Range", "bytes=" + offset + "-");
        return connection;
    }
    static byte[] readStream(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buffer = new byte[65536]; int n;
        while ((n = in.read(buffer)) != -1) { if (out.size() + n > limit) throw new IOException("响应过大。"); out.write(buffer, 0, n); } return out.toByteArray();
    }
    void checkStagingSpace(File candidate, long zipBytes, long stagedBytes) throws IOException {
        File cache = candidate.getParentFile();
        File installed = storage.file(storage.root());
        final boolean sameVolume;
        try {
            sameVolume = Os.stat(cache.getAbsolutePath()).st_dev == Os.stat(installed.getAbsolutePath()).st_dev;
        } catch (ErrnoException failure) {
            throw new IOException("无法检查下载缓存或游戏安装目录的可用空间。", failure);
        }
        long required = GameInstallSize.stagingBytes(zipBytes, stagedBytes);
        GameInstallSize.requireSpace(sameVolume ? "下载和安装" : "下载缓存", required, cache.getUsableSpace());
        if (!sameVolume) GameInstallSize.requireSpace("游戏安装目录", zipBytes, installed.getUsableSpace());
    }

    private static boolean isSpaceError(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof ErrnoException) {
                int errno = ((ErrnoException) cause).errno;
                if (errno == OsConstants.ENOSPC || errno == OsConstants.EDQUOT) return true;
            }
            String message = cause.getMessage();
            if (message != null && (message.contains("ENOSPC") || message.contains("EDQUOT")
                || message.contains("No space left on device") || message.contains("Disk quota exceeded"))) return true;
        }
        return false;
    }

    void install(JSONObject task) throws Exception {
        try {
            installArchive(task);
        } catch (IOException failure) {
            if (!isSpaceError(failure)) throw failure;
            throw new IOException("设备存储空间在下载或安装期间用尽，请清理空间后重试。", failure);
        }
    }

    private void installArchive(JSONObject task) throws Exception {
        long id = task.getLong("archiveVersionId");
        HttpURLConnection metadataRequest = connect("/api/archive-versions/" + id + "/web-play", 0);
        JSONObject metadata;
        try { if (metadataRequest.getResponseCode() != 200) throw new IOException("读取版本信息失败（" + metadataRequest.getResponseCode() + "）。");
            try (InputStream in = metadataRequest.getInputStream()) { metadata = new JSONObject(new String(readStream(in, 1048576), StandardCharsets.UTF_8)); }
        } finally { metadataRequest.disconnect(); }
        if (metadata.optLong("archiveVersionId") != id || metadata.optLong("workId") <= 0
            || !metadata.optString("manifestSha256").matches("[a-f0-9]{64}"))
            throw new IOException("服务器返回的游戏版本信息无效。");
        if (!Arrays.asList("rpg_maker_2000", "rpg_maker_2003", "rpg_maker_2003_maniac").contains(metadata.optString("engineFamily")))
            throw new IOException("这个游戏引擎不支持在本客户端本地游玩。");
        long contentBytes = metadata.optLong("installTotalSizeBytes");
        int fileCount = metadata.optInt("installTotalFiles");
        if (contentBytes < 1 || fileCount < 1) throw new IOException("服务器未提供有效的安装文件数量或大小。");
        if (fileCount > GameInstallSize.MAX_FILES)
            throw new IOException("安装包包含 " + fileCount + " 个文件，超过客户端支持的 " + GameInstallSize.MAX_FILES + " 个。");
        File partial = new File(context.getCacheDir(), "game-" + id + ".part");
        if ((!metadata.optString("manifestSha256").equals(task.optString("manifestSha256"))
            || !metadata.optString("downloadUrl").equals(task.optString("downloadUrl")))
            && partial.exists() && !partial.delete()) throw new IOException("无法清理上一版本的下载缓存。");
        synchronized (this) {
            check(task);
            for (String field : new String[]{"workId", "title", "manifestSha256", "coverBlobSha256", "engineFamily", "easyRpg", "downloadUrl", "installTotalSizeBytes", "installTotalFiles"}) task.put(field, metadata.opt(field));
            update(task, "installing", null);
        }
        File delta = new File(context.getCacheDir(), "game-" + id + ".delta");
        File candidate = partial;
        if (partial.length() == 0 && GameDelta.install(this, task, metadata, delta)) candidate = delta;
        else downloadArchive(task, metadata.getString("downloadUrl"), partial, contentBytes);

        check(task);
        JSONArray index;
        try { index = indexZip(candidate, task); } catch (Exception invalid) { check(task); candidate.delete(); throw invalid; }
        byte[] indexBytes = new JSONObject().put("files", index).toString().getBytes(StandardCharsets.UTF_8);
        Uri folder = folder(task, true);
        requireManaged(folder, task);
        GameInstallSize.requireSpace("写入游戏", indexBytes.length,
            storage.file(folder).getUsableSpace());
        storage.write(storage.child(folder, ".viprpg-install.json", "application/json", true), new JSONObject()
            .put("archiveVersionId", id).put("playKey", task.getString("playKey")).toString().getBytes(StandardCharsets.UTF_8));
        Uri marker = storage.child(folder, "installation.json", "application/json", false);
        if (marker != null) storage.delete(marker);
        File zip = storage.file(storage.child(folder, "game.zip", "application/zip", true));
        java.nio.file.Files.delete(zip.toPath());
        try {
            // Both paths normally share app-private storage. Keep the verified staging
            // inode until the installation marker is durable so interrupted tasks can resume.
            Os.link(candidate.getAbsolutePath(), zip.getAbsolutePath());
        } catch (ErrnoException linkUnavailable) {
            GameInstallSize.requireSpace("写入游戏", Math.addExact(candidate.length(), indexBytes.length), zip.getParentFile().getUsableSpace());
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[262144];
            try (InputStream in = new FileInputStream(candidate); FileOutputStream out = new FileOutputStream(zip)) {
                int n;
                while ((n = in.read(buffer)) != -1) { check(task); out.write(buffer, 0, n); digest.update(buffer, 0, n); }
                out.getFD().sync();
            }
            byte[] expected = digest.digest();
            try (InputStream in = new FileInputStream(zip)) {
                int n;
                while ((n = in.read(buffer)) != -1) { check(task); digest.update(buffer, 0, n); }
            }
            if (!Arrays.equals(expected, digest.digest())) throw new IOException("目录写入校验失败。");
        }
        storage.write(storage.child(folder, "index.json", "application/json", true), indexBytes);
        synchronized (this) {
            check(task); task.put("bytesPerSecond", 0).put("installedBytes", metadata.getLong("installTotalSizeBytes")).put("readyAt", Instant.now().toString()).put("status", "ready");
            try { storage.write(storage.child(folder, "installation.json", "application/json", true), task.toString().getBytes(StandardCharsets.UTF_8)); persist(); }
            catch (Exception e) { task.put("status", "failed"); throw e; }
        }
        partial.delete(); delta.delete();
        File cover = new File(context.getCacheDir(), "cover-" + task.optString("coverBlobSha256") + ".jpg");
        if (cover.isFile()) try (InputStream in = new FileInputStream(cover)) {
            storage.write(storage.child(folder, "cover.jpg", "image/jpeg", true), readStream(in, 150000));
        } catch (Exception optionalCover) { }
        if (!task.has("updateFrom")) reportInstalledPlay(task.getLong("workId"));
        removeUpdatedSource(task);
    }
    private void downloadArchive(JSONObject task, String url, File partial, long contentBytes) throws Exception {
        long offset = partial.length();
        HttpURLConnection download = connect(url, offset);
        try {
            int code = download.getResponseCode();
            // Only reached for a partial file matching the current manifest and download URL.
            if (code == 416 && GameInstallSize.completeOnRangeEnd(offset, download.getHeaderField("Content-Range"), contentBytes)) {
                // The normal ZIP index and CRC checks still run before publishing the install.
                return;
            }
            if (offset > 0 && (code == 200 || code == 416)) {
                download.disconnect();
                if (!partial.delete() && partial.exists()) throw new IOException("无法重置未完成的下载文件。");
                offset = 0;
                download = connect(url, 0);
                code = download.getResponseCode();
            }
            if (code != 200 && code != 206) throw new IOException("游戏下载失败（HTTP " + code + "）。");
            long total = GameInstallSize.downloadSize(download, code, offset, contentBytes);
            checkStagingSpace(partial, total, offset);
            synchronized (this) { check(task); task.put("downloadedBytes", offset).put("downloadBytesTotal", total).put("bytesPerSecond", 0); persist(); }
            try (InputStream in = download.getInputStream(); FileOutputStream out = new FileOutputStream(partial, offset > 0)) {
                byte[] bytes = new byte[262144]; int n; long count = offset, emitted = android.os.SystemClock.elapsedRealtime(), previousCount = offset;
                while ((n = in.read(bytes)) != -1) {
                    check(task);
                    if (n > total - count) throw new IOException("服务器发送的文件超过声明的安装包大小。");
                    out.write(bytes, 0, n); count += n;
                    long now = android.os.SystemClock.elapsedRealtime();
                    if (now - emitted >= 500) { synchronized(this) { check(task); task.put("downloadedBytes", count).put("downloadBytesTotal", total).put("bytesPerSecond", (count - previousCount) * 1000 / (now - emitted)); persist(); } emitted = now; previousCount = count; }
                }
                if (count != total) throw new IOException("下载文件不完整，已保留进度，可重试续传。");
                out.getFD().sync();
                synchronized (this) { check(task); task.put("bytesPerSecond", 0).put("downloadedBytes", count).put("downloadBytesTotal", count); persist(); }
            }
        } finally { download.disconnect(); }
    }

    private void reportInstalledPlay(long workId) {
        try {
            HttpURLConnection request = connect("/api/works/" + workId + "/played", 0);
            try {
                request.setConnectTimeout(10000); request.setReadTimeout(10000);
                request.setRequestMethod("POST"); request.setRequestProperty("Origin", BuildConfig.SITE_ORIGIN);
                request.setRequestProperty("User-Agent", android.webkit.WebSettings.getDefaultUserAgent(context));
                request.setDoOutput(true); request.setFixedLengthStreamingMode(0);
                request.getOutputStream().close();
                if (request.getResponseCode() != 204) throw new IOException("安装统计上报失败（" + request.getResponseCode() + "）。");
            } finally { request.disconnect(); }
        } catch (Exception unavailable) {
            // Counting is independent of a completed installation and never runs on game launch.
            android.util.Log.w("GameStore", "Installation play report unavailable", unavailable);
        }
    }
    private void cacheCover(JSONObject task) {
        String hash = task.optString("coverBlobSha256");
        if (!hash.matches("[a-f0-9]{64}")) return;
        try {
            HttpURLConnection connection = connect("/api/media/blobs/" + hash, 0);
            try {
                if (connection.getResponseCode() != 200) return;
                byte[] bytes; try (InputStream in = connection.getInputStream()) { bytes = readStream(in, 8 * 1024 * 1024); }
                android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options(); bounds.inJustDecodeBounds = true;
                android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                if (bounds.outWidth < 1 || bounds.outHeight < 1) return;
                bounds.inJustDecodeBounds = false; bounds.inSampleSize = 1;
                while (Math.max(bounds.outWidth, bounds.outHeight) / bounds.inSampleSize > 256) bounds.inSampleSize *= 2;
                android.graphics.Bitmap bitmap = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                if (bitmap == null) return;
                ByteArrayOutputStream out = new ByteArrayOutputStream(); bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, out); bitmap.recycle();
                File target = new File(context.getCacheDir(), "cover-" + hash + ".jpg");
                try (FileOutputStream file = new FileOutputStream(target)) { file.write(out.toByteArray()); }
                Runnable callback = changed; if (callback != null) callback.run();
            } finally { connection.disconnect(); }
        } catch (Exception optionalCover) { android.util.Log.w("GameStore", "Cover download failed", optionalCover); }
    }
    String cover(String key) throws Exception {
        JSONObject task; synchronized (this) { task = new JSONObject(byKey(key).toString()); }
        String hash = task.optString("coverBlobSha256"); if (!hash.matches("[a-f0-9]{64}")) return null;
        File file = new File(context.getCacheDir(), "cover-" + hash + ".jpg");
        if (!file.isFile()) {
            try {
                Uri folder = folder(task, false);
                Uri saved = folder == null ? null : storage.child(folder, "cover.jpg", "image/jpeg", false);
                if (saved != null) return "data:image/jpeg;base64," + android.util.Base64.encodeToString(storage.read(saved, 150000), android.util.Base64.NO_WRAP);
            } catch (Exception missingCover) { }
            cacheCover(task);
        }
        if (!file.isFile()) return null;
        try (InputStream in = new FileInputStream(file)) {
            return "data:image/jpeg;base64," + android.util.Base64.encodeToString(readStream(in, 150000), android.util.Base64.NO_WRAP);
        }
    }
    private JSONArray indexZip(File source, JSONObject metadata) throws Exception {
        JSONArray files = new JSONArray(); Set<String> paths = new HashSet<>(); long total = 0;
        byte[] buffer = new byte[262144];
        try (RandomAccessFile zip = new RandomAccessFile(source, "r")) {
            while (true) {
                check(metadata); long signature = Integer.toUnsignedLong(Integer.reverseBytes(zip.readInt()));
                if (signature == 0x02014b50L || signature == 0x06054b50L) break;
                if (signature != 0x04034b50L) throw new IOException("ZIP 结构无效。");
                zip.skipBytes(2); int flags = Short.toUnsignedInt(Short.reverseBytes(zip.readShort())); int method = Short.toUnsignedInt(Short.reverseBytes(zip.readShort())); zip.skipBytes(4);
                long crc = Integer.toUnsignedLong(Integer.reverseBytes(zip.readInt())); long size = Integer.toUnsignedLong(Integer.reverseBytes(zip.readInt())); long unpacked = Integer.toUnsignedLong(Integer.reverseBytes(zip.readInt()));
                int nameSize = Short.toUnsignedInt(Short.reverseBytes(zip.readShort())), extra = Short.toUnsignedInt(Short.reverseBytes(zip.readShort()));
                if ((flags & 9) != 0 || method != 0 || size != unpacked || size == GameInstallSize.ZIP32_ENTRY_LIMIT) throw new IOException("ZIP 格式不受支持。");
                byte[] name = new byte[nameSize]; zip.readFully(name); zip.skipBytes(extra); String path = new String(name, StandardCharsets.UTF_8).replace('\\', '/');
                String checkedPath = path.endsWith("/") ? path.substring(0, path.length() - 1) : path;
                List<String> segments = Arrays.asList(checkedPath.split("/", -1));
                if (segments.contains("") || segments.contains(".") || segments.contains("..") || path.contains(":") || path.indexOf('\0') >= 0) throw new IOException("游戏路径无效。");
                long start = zip.getFilePointer(); CRC32 sum = new CRC32(); long left = size;
                while (left > 0) { check(metadata); int n = zip.read(buffer, 0, (int)Math.min(left, buffer.length)); if (n < 0) throw new IOException("ZIP 不完整。"); sum.update(buffer, 0, n); left -= n; }
                if (sum.getValue() != crc) throw new IOException("游戏文件校验失败：" + path);
                if (path.endsWith("/")) continue;
                if (!paths.add(path.toLowerCase(Locale.ROOT))) throw new IOException("游戏文件路径重复。");
                if (paths.size() > GameInstallSize.MAX_FILES) throw new IOException("ZIP 文件数超过 " + GameInstallSize.MAX_FILES + " 个。");
                if (shouldSkipLocalInstallFile(path)) continue;
                files.put(new JSONObject().put("filename", path).put("start", start).put("end", start + size).put("crc32", crc)); total += size;
            }
        }
        if (files.length() != metadata.getInt("installTotalFiles") || total != metadata.getLong("installTotalSizeBytes")) throw new IOException("游戏文件数量或大小与版本信息不一致。");
        return files;
    }
    // Keep aligned with lib/archive/web-play-local-policy.ts: metadata counts only runtime files.
    // Root DLLs used for engine/patch detection must remain in the runtime index.
    private static boolean shouldSkipLocalInstallFile(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        switch (lower) {
            case "accord.dll": case "ultimate_rt_eb.dll": case "harmony.dll":
            case "dynloader.dll": case "destiny.dll": return false;
            default:
                String name = lower.substring(lower.lastIndexOf('/') + 1);
                return name.endsWith(".dll") || name.endsWith(".exe") || name.endsWith(".txt");
        }
    }
}
