package com.shimizukenta.secssim.app.update;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.sun.net.httpserver.HttpServer;

/**
 * 产物下载：能下、算得出校验值、只从允许的主机下、超限就断。
 *
 * <p>下载的是要拿去执行的安装包，所以"不该下"的两条（外站地址、超限）比
 * "能下"更重要：前者挡的是被篡改的发布页把人带到别处去，后者挡的是把磁盘写满。</p>
 */
class GitHubReleaseFetcherDownloadTest {

    @TempDir
    Path directory;

    private HttpServer server;

    @AfterEach
    void stop() {
        if (this.server != null) {
            this.server.stop(0);
        }
    }

    private GitHubReleaseFetcher fetcher() {
        return new GitHubReleaseFetcher("http://127.0.0.1:" + this.server.getAddress().getPort());
    }

    private void start(int status, byte[] payload) throws IOException {
        this.server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        this.server.createContext("/", exchange -> {
            exchange.sendResponseHeaders(status, payload.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(payload);
            }
        });
        this.server.start();
    }

    private String url(String path) {
        return "http://127.0.0.1:" + this.server.getAddress().getPort() + path;
    }

    @Test
    void writesTheFileAndReportsItsHash() throws Exception {
        byte[] payload = "installer-bytes".getBytes(StandardCharsets.UTF_8);
        start(200, payload);
        Path target = this.directory.resolve("setup.exe");

        ReleaseFetcher.Downloaded downloaded = fetcher().download(url("/setup.exe"), target, 0L);

        assertEquals(payload.length, downloaded.size());
        assertEquals(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(payload)),
                downloaded.sha256());
        assertEquals("installer-bytes", Files.readString(target, StandardCharsets.UTF_8));
    }

    @Test
    void refusesAddressesOutsideGitHubAndTheConfiguredSource() {
        GitHubReleaseFetcher production = new GitHubReleaseFetcher(GitHubReleaseFetcher.DEFAULT_API_BASE);

        IOException error = assertThrows(IOException.class, () -> production
                .download("https://evil.example/setup.exe", this.directory.resolve("a.exe"), 0L));

        assertTrue(error.getMessage().contains("GitHub"), error.getMessage());
    }

    @Test
    void stopsAtTheSizeCapAndLeavesNothingBehind() throws Exception {
        byte[] payload = "0123456789".getBytes(StandardCharsets.UTF_8);
        start(200, payload);
        Path target = this.directory.resolve("big.exe");

        IOException error = assertThrows(IOException.class,
                () -> fetcher().download(url("/big.exe"), target, 4L));

        assertTrue(error.getMessage().contains("大小上限"), error.getMessage());
        assertFalse(Files.exists(target), "超限的产物不该留在盘上");
        assertFalse(Files.exists(target.resolveSibling("big.exe.part")), "临时文件也该清掉");
    }

    @Test
    void nonOkStatusIsAFailure() throws Exception {
        start(404, new byte[0]);

        IOException error = assertThrows(IOException.class,
                () -> fetcher().download(url("/missing.exe"), this.directory.resolve("m.exe"), 0L));

        assertTrue(error.getMessage().contains("404"), error.getMessage());
    }
}
