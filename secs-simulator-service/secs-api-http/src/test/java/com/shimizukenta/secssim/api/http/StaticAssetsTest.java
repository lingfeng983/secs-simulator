package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * 静态资源托管：同源提供前端，浏览器不需要任何 CORS 配置。
 */
class StaticAssetsTest {

    
    @TempDir
    Path root;

    private HttpApiServer server;
    private String base;

    @BeforeEach
    void startServer() throws IOException {
        Files.writeString(this.root.resolve("index.html"), "<html><body>MARKER</body></html>",
                StandardCharsets.UTF_8);
        Files.writeString(this.root.resolve("app.js"), "console.log('hi');", StandardCharsets.UTF_8);

        this.server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0), AccessControl.open(),
                new StubContext(), this.root);
        this.base = "http://127.0.0.1:" + this.server.port();
    }

    @AfterEach
    void stopServer() {
        this.server.close();
    }

    @Test
    void servesIndexHtmlAtRoot() throws Exception {
        HttpResponse<String> response = get("/");

        assertEquals(200, response.statusCode());
        assertTrue(response.body().contains("MARKER"));
        assertTrue(response.headers().firstValue("Content-Type").orElse("").startsWith("text/html"));
    }

    @Test
    void servesJavaScriptWithProperContentType() throws Exception {
        HttpResponse<String> response = get("/app.js");

        assertEquals(200, response.statusCode());
        assertTrue(response.headers().firstValue("Content-Type").orElse("").startsWith("text/javascript"));
        assertTrue(response.body().contains("console.log"));
    }

    @Test
    void compressesTextAssetsWithGzipWhenAccepted() throws Exception {
        String script = "console.log('" + "压缩内容".repeat(200) + "');";
        Files.writeString(this.root.resolve("app.js"), script, StandardCharsets.UTF_8);

        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        HttpRequest gzipReq = HttpRequest.newBuilder(URI.create(this.base + "/app.js"))
                .header("Accept-Encoding", "gzip")
                .timeout(Duration.ofSeconds(10)).GET().build();
        HttpResponse<byte[]> gzipRes = client.send(gzipReq, HttpResponse.BodyHandlers.ofByteArray());

        assertEquals(200, gzipRes.statusCode());
        assertEquals("gzip", gzipRes.headers().firstValue("Content-Encoding").orElse(""));
        assertEquals("Accept-Encoding", gzipRes.headers().firstValue("Vary").orElse(""));
        assertTrue(gzipRes.body().length < script.getBytes(StandardCharsets.UTF_8).length / 2,
                "重复文本压缩后应明显变小");
        String unzipped;
        try (java.util.zip.GZIPInputStream in = new java.util.zip.GZIPInputStream(
                new java.io.ByteArrayInputStream(gzipRes.body()))) {
            unzipped = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        assertEquals(script, unzipped);
        assertFalse(gzipRes.headers().firstValue("Content-Length").orElse("")
                .equals(String.valueOf(script.getBytes(StandardCharsets.UTF_8).length)));

        /* 不接受 gzip 的客户端仍拿原文，且 ETag 与 gzip 版本不同 */
        HttpRequest plainReq = HttpRequest.newBuilder(URI.create(this.base + "/app.js"))
                .timeout(Duration.ofSeconds(10)).GET().build();
        HttpResponse<byte[]> plainRes = client.send(plainReq, HttpResponse.BodyHandlers.ofByteArray());
        assertEquals("", plainRes.headers().firstValue("Content-Encoding").orElse(""));
        assertEquals(script, new String(plainRes.body(), StandardCharsets.UTF_8));
        assertFalse(gzipRes.headers().firstValue("ETag").orElse("")
                .equals(plainRes.headers().firstValue("ETag").orElse("x")));

        /* q=0 表示显式拒绝 gzip */
        HttpRequest rejectReq = HttpRequest.newBuilder(URI.create(this.base + "/app.js"))
                .header("Accept-Encoding", "gzip;q=0")
                .timeout(Duration.ofSeconds(10)).GET().build();
        HttpResponse<byte[]> rejectRes = client.send(rejectReq, HttpResponse.BodyHandlers.ofByteArray());
        assertEquals("", rejectRes.headers().firstValue("Content-Encoding").orElse(""));
    }

    @Test
    void unknownPathFallsBackToIndexForSpa() throws Exception {
        HttpResponse<String> response = get("/some/deep/route");

        assertEquals(200, response.statusCode());
        assertTrue(response.body().contains("MARKER"), "未知路径回落到 index.html");
    }

    @Test
    void missingAssetWithExtensionIs404() throws Exception {
        HttpResponse<String> response = get("/missing.js");

        assertEquals(404, response.statusCode(), "带扩展名的缺失文件不应回落成 HTML");
        assertFalse(response.body().contains("MARKER"));
    }

    @Test
    void pathTraversalDoesNotLeakFilesOutsideRoot() throws Exception {
        Path secret = this.root.getParent().resolve("secret.txt");
        Files.writeString(secret, "SECRET-CONTENT", StandardCharsets.UTF_8);

        HttpResponse<String> response = get("/%2e%2e/secret.txt");
        assertFalse(response.body().contains("SECRET-CONTENT"), "不得越过 web root");
    }

    @Test
    void siblingPrefixIsNotTreatedAsInsideRoot() throws Exception {
        /* 目录名与 web root 同前缀（root-evil），startsWith 必须按路径段比较而不是字符串前缀 */
        Path evil = this.root.getParent().resolve(this.root.getFileName() + "-evil");
        Files.createDirectories(evil);
        Files.writeString(evil.resolve("leak.txt"), "SIBLING-SECRET", StandardCharsets.UTF_8);

        HttpResponse<String> response = get("/%2e%2e/" + evil.getFileName() + "/leak.txt");

        assertFalse(response.body().contains("SIBLING-SECRET"), "同前缀兄弟目录也必须在 root 之外");
        assertEquals(403, response.statusCode());
    }

    @Test
    void etagAllowsRevalidation() throws Exception {
        HttpResponse<String> first = get("/app.js");
        assertEquals(200, first.statusCode());
        String etag = first.headers().firstValue("ETag").orElse("");
        assertFalse(etag.isEmpty(), "静态资源应带 ETag");

        HttpResponse<String> second = get("/app.js", "If-None-Match", etag);
        assertEquals(304, second.statusCode());
    }

    @Test
    void apiIsNotShadowedByStaticHandler() throws Exception {
        HttpResponse<String> health = get("/api/v1/health");
        assertEquals(200, health.statusCode());
        assertTrue(health.body().contains("\"ok\":true"));
    }

    private HttpResponse<String> get(String path) throws Exception {
        return get(path, new String[0]);
    }

    private HttpResponse<String> get(String path, String... headers) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(this.base + path))
                .timeout(Duration.ofSeconds(10))
                .GET();

        for (int i = 0; i + 1 < headers.length; i += 2) {
            builder.header(headers[i], headers[i + 1]);
        }

        return HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build()
                .send(builder.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }

    /** 最小上下文桩。 */
    private static final class StubContext implements ApiContext {

        @Override
        public String mode() {
            return "test";
        }

        @Override
        public String version() {
            return "test";
        }

        @Override
        public String extraHealthJson() {
            return "";
        }

        @Override
        public void requestShutdown() {
            /* 桩 */
        }
    }
}
