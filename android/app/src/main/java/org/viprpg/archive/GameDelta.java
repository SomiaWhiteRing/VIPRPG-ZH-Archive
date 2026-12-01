package org.viprpg.archive;

import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipException;
import java.util.zip.ZipOutputStream;
import org.json.*;

/** Rebuild a runtime ZIP from checked local files and immutable remote byte ranges. */
final class GameDelta {
    private static final class InvalidLocalEntry extends IOException {
        InvalidLocalEntry(String path) { super(path); }
    }

    static boolean install(GameStore store, JSONObject task, JSONObject metadata, File output) throws Exception {
        JSONObject base = store.deltaBase(metadata.getLong("workId"), task.getString("playKey"));
        if (base == null) return false;
        Uri oldZip;
        JSONArray oldFiles;
        try {
            Uri folder = store.folder(base, false);
            oldZip = store.storage.child(folder, "game.zip", "application/zip", false);
            oldFiles = store.storage.json(store.storage.child(folder, "index.json", "application/json", false)).getJSONArray("files");
            if (oldZip == null) return false;
        } catch (Exception missing) { return false; }
        HttpURLConnection request = store.connect("/api/archive-versions/" + metadata.getLong("archiveVersionId") + "/file-index", 0);
        JSONObject index;
        try {
            int code = request.getResponseCode();
            if (code == 404) return false;
            if (code != 200) throw new IOException("读取版本信息失败（" + code + "）。");
            try (InputStream input = request.getInputStream()) {
                index = new JSONObject(new String(GameStore.readStream(input, 16 * 1024 * 1024), StandardCharsets.UTF_8));
            }
        } finally { request.disconnect(); }
        long zipSize = index.getLong("zipSize");
        String etag = index.getString("etag");
        JSONArray files = index.getJSONArray("files");
        if (index.getInt("schema") != 1 || index.getLong("archiveVersionId") != metadata.getLong("archiveVersionId")
            || index.getLong("workId") != metadata.getLong("workId") || !index.getString("manifestSha256").equals(metadata.getString("manifestSha256"))
            || zipSize <= 0 || !etag.matches("\"[^\"\\r\\n]+\"") || files.length() != metadata.getInt("installTotalFiles"))
            throw new IOException("游戏索引无效，请重新安装。");
        Set<String> paths = new HashSet<>();
        long total = 0, outputBytes = GameInstallSize.ZIP_END_BYTES;
        for (int i = 0; i < files.length(); i++) {
            JSONObject file = files.getJSONObject(i);
            String path = file.getString("path");
            List<String> parts = Arrays.asList(path.split("/", -1));
            long size = file.getLong("size"), offset = file.getLong("offset"), crc = file.getLong("crc32");
            if (parts.contains("") || parts.contains(".") || parts.contains("..") || path.contains("\\") || path.contains(":") || path.indexOf('\0') >= 0
                || !paths.add(path.toLowerCase(Locale.ROOT)) || size < 0 || offset < 0 || offset > zipSize - size
                || crc < 0 || crc > 0xffffffffL) throw new IOException("游戏索引无效，请重新安装。");
            if (size > metadata.getLong("installTotalSizeBytes") - total)
                throw new IOException("差量更新索引的文件大小超过版本声明。");
            total += size;
            outputBytes = Math.addExact(outputBytes, GameInstallSize.storedEntryBytes(path, size));
        }
        if (total != metadata.getLong("installTotalSizeBytes")) throw new IOException("游戏文件数量或大小与版本信息不一致。");
        // ZipOutputStream would add ZIP64 structures not included in the STORE layout below.
        if (outputBytes >= GameInstallSize.ZIP32_ENTRY_LIMIT) return false;
        // This intermediate file cannot be resumed. A prior interrupted rebuild is safe to discard.
        Files.deleteIfExists(output.toPath());
        store.checkStagingSpace(output, outputBytes, 0);
        try {
            try {
                rebuild(store, task, metadata, output, oldZip, oldFiles, files, zipSize, etag, false);
            } catch (InvalidLocalEntry staleIndex) {
                // Recheck the old bytes and download damaged entries on the repair pass.
                rebuild(store, task, metadata, output, oldZip, oldFiles, files, zipSize, etag, true);
            }
            if (output.length() != outputBytes) throw new IOException("差量更新生成的 ZIP 大小与文件索引不一致。");
        } catch (Exception failure) {
            try { Files.deleteIfExists(output.toPath()); } catch (IOException cleanup) { failure.addSuppressed(cleanup); }
            throw failure;
        }
        return true;
    }

    private static void rebuild(GameStore store, JSONObject task, JSONObject metadata, File output, Uri oldZip,
        JSONArray oldFiles, JSONArray files, long zipSize, String etag, boolean verifyOldBytes) throws Exception {
        Map<String, JSONObject> old = new HashMap<>(), reusable = new HashMap<>();
        for (int i = 0; i < oldFiles.length(); i++) {
            JSONObject file = oldFiles.getJSONObject(i); old.put(file.getString("filename").toLowerCase(Locale.ROOT), file);
        }
        long needed = 0, downloaded = 0, reusedBytes = 0, downloadMillis = 0;
        int reusedFiles = 0;
        byte[] buffer = new byte[262144];
        try (ParcelFileDescriptor descriptor = store.storage.open(oldZip, "r");
             FileInputStream local = new ParcelFileDescriptor.AutoCloseInputStream(descriptor)) {
            for (int i = 0; i < files.length(); i++) {
                store.check(task);
                JSONObject file = files.getJSONObject(i), previous = old.get(file.getString("path").toLowerCase(Locale.ROOT));
                long size = file.getLong("size");
                if (previous != null && previous.getLong("start") >= 0 && previous.getLong("end") <= local.getChannel().size()
                    && previous.getLong("end") - previous.getLong("start") == size) {
                    if (!verifyOldBytes && previous.has("crc32")) {
                        if (previous.getLong("crc32") == file.getLong("crc32")) {
                            reusable.put(file.getString("path"), previous);
                            continue;
                        }
                        needed += size;
                        continue;
                    }
                    local.getChannel().position(previous.getLong("start"));
                    CRC32 crc = new CRC32(); long left = size;
                    while (left > 0) { store.check(task); int n = local.read(buffer, 0, (int)Math.min(left, buffer.length));
                        if (n < 0) break; crc.update(buffer, 0, n); left -= n; }
                    if (left == 0 && crc.getValue() == file.getLong("crc32")) { reusable.put(file.getString("path"), previous); continue; }
                }
                needed += size;
            }
            synchronized (store) {
                task.put("downloadedBytes", 0).put("downloadBytesTotal", needed).put("bytesPerSecond", 0)
                    .put("reusedFiles", 0).put("reusedBytes", 0); store.persist();
            }
            try (FileOutputStream raw = new FileOutputStream(output); ZipOutputStream zip = new ZipOutputStream(new BufferedOutputStream(raw), StandardCharsets.UTF_8)) {
                for (int i = 0; i < files.length(); i++) {
                    store.check(task);
                    JSONObject file = files.getJSONObject(i), previous = reusable.get(file.getString("path"));
                    long size = file.getLong("size"), offset = file.getLong("offset");
                    ZipEntry entry = new ZipEntry(file.getString("path"));
                    entry.setMethod(ZipEntry.STORED); entry.setSize(size); entry.setCompressedSize(size); entry.setCrc(file.getLong("crc32")); entry.setTime(GameInstallSize.ZIP_TIME);
                    zip.putNextEntry(entry);
                    if (previous != null) {
                        local.getChannel().position(previous.getLong("start"));
                        long left = size;
                        while (left > 0) { store.check(task); int n = local.read(buffer, 0, (int)Math.min(left, buffer.length));
                            if (n < 0) throw new InvalidLocalEntry(file.getString("path")); zip.write(buffer, 0, n); left -= n; }
                        reusedFiles++; reusedBytes += size;
                    } else if (size > 0) {
                        long started = SystemClock.elapsedRealtime(), reported = started;
                        HttpURLConnection download = store.connect(metadata.getString("downloadUrl"), 0);
                        download.setRequestProperty("Range", "bytes=" + offset + "-" + (offset + size - 1));
                        download.setRequestProperty("If-Range", etag);
                        try {
                            if (download.getResponseCode() != 206 || !etag.equals(download.getHeaderField("ETag")) ||
                                !("bytes " + offset + "-" + (offset + size - 1) + "/" + zipSize).equals(download.getHeaderField("Content-Range")))
                                throw new IOException("续传范围无效。");
                            try (InputStream input = download.getInputStream()) {
                                long left = size;
                                while (left > 0) {
                                    store.check(task);
                                    int n = input.read(buffer, 0, (int)Math.min(left, buffer.length));
                                    if (n < 0) throw new EOFException("下载文件不完整。");
                                    zip.write(buffer, 0, n); left -= n; downloaded += n;
                                    long now = SystemClock.elapsedRealtime();
                                    if (now - reported >= 500) {
                                        synchronized (store) {
                                            store.check(task);
                                            task.put("downloadedBytes", downloaded)
                                                .put("bytesPerSecond", downloaded * 1000 / (downloadMillis + now - started));
                                            store.persist();
                                        }
                                        reported = now;
                                    }
                                }
                                if (input.read() != -1) throw new IOException("下载文件不完整。");
                            }
                        } finally { download.disconnect(); }
                        downloadMillis += Math.max(1, SystemClock.elapsedRealtime() - started);
                    }
                    try {
                        zip.closeEntry(); // Verify the actual bytes against the new index.
                    } catch (ZipException mismatch) {
                        if (previous != null && !verifyOldBytes) throw new InvalidLocalEntry(file.getString("path"));
                        throw mismatch;
                    }
                    synchronized (store) {
                        store.check(task);
                        task.put("downloadedBytes", downloaded).put("bytesPerSecond", downloaded * 1000 / Math.max(1, downloadMillis))
                            .put("reusedFiles", reusedFiles).put("reusedBytes", reusedBytes); store.persist();
                    }
                }
                zip.finish(); zip.flush(); raw.getFD().sync();
            }
        }
    }
}
