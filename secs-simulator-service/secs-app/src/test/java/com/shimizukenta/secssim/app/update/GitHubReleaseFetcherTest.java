package com.shimizukenta.secssim.app.update;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/**
 * GitHub API 拉取：路径、请求头与各类非 200 响应的可读报错。
 */
class GitHubReleaseFetcherTest {

    private HttpServer server;

    @AfterEach
    void stopServer() {
        if (this.server != null) {
            this.server.stop(0);
        }
    }

    @Test
    void requestsLatestReleaseWithGitHubHeaders() throws Exception {
        AtomicReference<String> path = new AtomicReference<>();
        AtomicReference<String> accept = new AtomicReference<>();
        AtomicReference<String> userAgent = new AtomicReference<>();
        AtomicReference<String> version = new AtomicReference<>();
        start(exchange -> {
            path.set(exchange.getRequestURI().getPath());
            accept.set(exchange.getRequestHeaders().getFirst("Accept"));
            userAgent.set(exchange.getRequestHeaders().getFirst("User-Agent"));
            version.set(exchange.getRequestHeaders().getFirst("X-GitHub-Api-Version"));
            respond(exchange, 200, "{\"tag_name\":\"v3.8.0\"}");
        });

        String body = fetcher("").fetchLatestRelease("lingfeng983/secs-simulator");

        assertEquals("{\"tag_name\":\"v3.8.0\"}", body);
        assertEquals("/repos/lingfeng983/secs-simulator/releases/latest", path.get());
        assertEquals("application/vnd.github+json", accept.get());
        assertEquals("secs-simulator", userAgent.get());
        assertEquals("2022-11-28", version.get());
    }

    @Test
    void mapsNotFoundToReadableError() throws Exception {
        start(exchange -> respond(exchange, 404, "{\"message\":\"Not Found\"}"));

        IOException error = assertThrows(IOException.class,
                () -> fetcher("").fetchLatestRelease("lingfeng983/secs-simulator"));
        assertTrue(error.getMessage().contains("还没有已发布"), error.getMessage());
    }

    @Test
    void mapsRateLimitToReadableError() throws Exception {
        start(exchange -> respond(exchange, 403, "{\"message\":\"API rate limit exceeded\"}"));

        IOException error = assertThrows(IOException.class,
                () -> fetcher("").fetchLatestRelease("lingfeng983/secs-simulator"));
        assertTrue(error.getMessage().contains("访问受限"), error.getMessage());
    }

    @Test
    void mapsOtherStatusToReadableError() throws Exception {
        start(exchange -> respond(exchange, 500, "oops"));

        IOException error = assertThrows(IOException.class,
                () -> fetcher("").fetchLatestRelease("lingfeng983/secs-simulator"));
        assertTrue(error.getMessage().contains("500"), error.getMessage());
    }

    @Test
    void rejectsBlankBody() throws Exception {
        start(exchange -> respond(exchange, 200, "   "));

        IOException error = assertThrows(IOException.class,
                () -> fetcher("").fetchLatestRelease("lingfeng983/secs-simulator"));
        assertTrue(error.getMessage().contains("空"), error.getMessage());
    }

    @Test
    void rejectsInvalidRepoInsteadOfThrowingUnchecked() {
        IOException error = assertThrows(IOException.class,
                () -> fetcher("").fetchLatestRelease("bad repo"));
        assertTrue(error.getMessage().contains("更新地址不合法"), error.getMessage());
    }

    private GitHubReleaseFetcher fetcher(String apiBase) {
        String base = apiBase.isEmpty()
                ? (this.server == null
                        ? "http://127.0.0.1:9"
                        : "http://127.0.0.1:" + this.server.getAddress().getPort())
                : apiBase;
        return new GitHubReleaseFetcher(base, Duration.ofSeconds(2), Duration.ofSeconds(5));
    }

    private void start(com.sun.net.httpserver.HttpHandler handler) throws IOException {
        this.server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        this.server.createContext("/", handler);
        this.server.start();
    }

    private static void respond(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }
}
