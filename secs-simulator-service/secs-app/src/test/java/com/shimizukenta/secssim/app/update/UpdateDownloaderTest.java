package com.shimizukenta.secssim.app.update;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * 安装包下载的门槛：只下这次发布里的 Windows 安装包，大小对得上，路径不许花活。
 *
 * <p>下载出来的东西是要拿去执行的，所以"拒绝"的用例比"成功"的用例更重要：
 * 名字带目录的、不在发布里的、不是 Windows 安装包的、大小对不上的，一律不下。</p>
 */
class UpdateDownloaderTest {

    private static final String INSTALLER = "SECS.Simulator_3.8.0_x64-setup.exe";

    @TempDir
    Path workDir;

    /** 把发布快照里的产物与要下的大小对齐，避免每个用例都写一长串。 */
    private static UpdateInfo info(long size) {
        return new UpdateInfo("owner/name", "3.7.1", "3.8.0", true, "3.8.0",
                "https://example.test/r", "2026-12-01T00:00:00Z", "notes",
                List.of(new ReleaseAsset(INSTALLER, "windows", "https://example.test/" + INSTALLER, size),
                        new ReleaseAsset("secs-sim-3.8.0-linux-x64.tar.gz", "linux",
                                "https://example.test/linux", 100L)),
                List.of(), 1L);
    }

    private static ReleaseFetcher fetcher(byte[] payload) {
        return new ReleaseFetcher() {
            @Override
            public String fetchLatestRelease(String repo) {
                return "{}";
            }

            @Override
            public ReleaseFetcher.Downloaded download(String url, Path target, long maxBytes) throws IOException {
                Files.write(target, payload);
                return new ReleaseFetcher.Downloaded(payload.length, sha256(payload));
            }
        };
    }

    private static String sha256(byte[] payload) {
        try {
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            return java.util.HexFormat.of().formatHex(digest.digest(payload));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void writesIntoUpdatesFolderAndReportsHash() throws Exception {
        byte[] payload = "installer-bytes".getBytes(StandardCharsets.UTF_8);

        UpdateDownloader.Result result = UpdateDownloader.download(
                fetcher(payload), info(payload.length), INSTALLER, this.workDir);

        assertEquals(INSTALLER, result.name());
        assertEquals(this.workDir.resolve("updates").resolve(INSTALLER).toAbsolutePath(), result.path());
        assertEquals(payload.length, result.size());
        assertEquals(sha256(payload), result.sha256());
        assertTrue(Files.exists(result.path()));
        assertTrue(UpdateDownloader.toJson(result).contains("\"ok\":true"));
    }

    @Test
    void rejectsNamesThatCouldEscapeTheFolderOrShell() {
        for (String name : List.of("../evil.exe", "a/b.exe", "a b.exe", "x\".exe", ".hidden", "")) {
            IOException error = assertThrows(IOException.class, () -> UpdateDownloader.download(
                    fetcher(new byte[] {1}), info(1), name, this.workDir), "应拒绝: " + name);
            assertTrue(error.getMessage().contains("不合法") || error.getMessage().contains("没有这个产物"),
                    error.getMessage());
        }
    }

    @Test
    void rejectsAssetsThatAreNotInThisReleaseOrNotWindows() {
        assertThrows(IOException.class, () -> UpdateDownloader.download(
                fetcher(new byte[] {1}), info(1), "other.exe", this.workDir));
        IOException notWindows = assertThrows(IOException.class, () -> UpdateDownloader.download(
                fetcher(new byte[] {1}), info(1), "secs-sim-3.8.0-linux-x64.tar.gz", this.workDir));
        assertTrue(notWindows.getMessage().contains("Windows"), notWindows.getMessage());
    }

    @Test
    void sizeMismatchDeletesTheFileSoNobodyRunsIt() throws Exception {
        byte[] payload = "short".getBytes(StandardCharsets.UTF_8);

        IOException error = assertThrows(IOException.class, () -> UpdateDownloader.download(
                fetcher(payload), info(payload.length + 10L), INSTALLER, this.workDir));

        assertTrue(error.getMessage().contains("大小"), error.getMessage());
        assertFalse(Files.exists(this.workDir.resolve("updates").resolve(INSTALLER)),
                "大小对不上的文件不该留在盘上等人去点");
    }
}
