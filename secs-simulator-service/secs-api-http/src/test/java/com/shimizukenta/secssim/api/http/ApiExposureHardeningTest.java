package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.sun.net.httpserver.HttpExchange;

/**
 * HTTP 层的暴露面守卫。
 *
 * <p>四组断言，每一组都对着一个<b>曾经能被打穿</b>的口子：</p>
 * <ul>
 *   <li>集合端点按前缀匹配：{@code /api/v1/shutdownXYZ} 能把服务器停掉；</li>
 *   <li>跨站写保护拿请求自己的 {@code Host} 当基准：DNS 重绑定直接绕过；</li>
 *   <li>坏掉的 {@code If-Match} 被当成"没带"：并发保护被静默关掉；</li>
 *   <li>405 不带 {@code Allow} 头、正文超限回 400 而不是 413。</li>
 * </ul>
 *
 * <p>这些用例必须能变红：它们断言的是状态码与响应头，
 * 哪条断言放松了，缺陷就会悄悄回来。</p>
 */
class ApiExposureHardeningTest {

    private HttpApiServer server;
    private String base;

    /** 服务端线程自增、测试线程读取：必须可见。 */
    private volatile int shutdownCalls;

    /** 分段保存收到的 If-Match 解析结果。 */
    private final List<String> sectionSaves = new ArrayList<>();

    private static final String CONFIG_TEXT = "{\"秘密\":\"不要外泄\"}";

    private static final long MODIFIED_MS = 1_700_000_000_000L;

    @TempDir
    Path webRoot;

    @BeforeEach
    void startServer() throws IOException {
        Files.writeString(this.webRoot.resolve("index.html"), "<html>ok</html>");
        Files.writeString(this.webRoot.resolve("app.js"), "console.log(1);");

        ApiContext context = new ApiContext() {
            @Override
            public String mode() {
                return "integrated";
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
                ApiExposureHardeningTest.this.shutdownCalls += 1;
            }

            @Override
            public ApiContext.ConfigSnapshot configSnapshot(String name) {
                return new ApiContext.ConfigSnapshot(CONFIG_TEXT, MODIFIED_MS);
            }

            @Override
            public List<String> validateConfig(String text) {
                return List.of();
            }

            @Override
            public ApiContextConfigOps.SectionSaveResult saveConfigSections(String name, String body,
                                                                            Long expectedModifiedMs,
                                                                            boolean confirmOverwrite) {
                ApiExposureHardeningTest.this.sectionSaves.add(
                        name + "|" + expectedModifiedMs + "|" + confirmOverwrite);
                return new ApiContextConfigOps.SectionSaveResult(200, "{\"ok\":true}");
            }
        };
        this.server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0),
                AccessControl.open(), context, this.webRoot, null, null, null);
        this.base = "http://127.0.0.1:" + this.server.port();
    }

    @AfterEach
    void stopServer() {
        this.server.close();
    }

    /**
     * 关机响应先写出、{@code requestShutdown()} 随后才执行；服务端线程与测试线程的调度
     * 在 Linux 上可能晚一拍，给一个很短的上界等待，避免把"响应已回、回调未到"当成没停机。
     */
    private void awaitShutdownCalls(int expected) {
        com.shimizukenta.secssim.testsupport.Await.until("shutdown 回调达到 " + expected + " 次",
                2_000, () -> this.shutdownCalls >= expected);
    }

    /* ---------- P0-2：集合端点必须精确匹配路径 ---------- */

    /**
     * 拼错的路径必须看到 404，而不是"刚好命中"的集合端点。
     *
     * <p>{@code com.sun.net.httpserver} 按前缀匹配：注册 {@code /api/v1/sessions}
     * 之后，{@code /api/v1/sessionsXYZ} 也会进同一个处理器。端点越"敏感"
     * （关机、批量建设备），这条前缀匹配就越要命。</p>
     */
    @Test
    void mangledCollectionPathsAreNotFound() throws Exception {
        List<String> mangled = List.of(
                "/api/v1/sessionsXYZ",
                "/api/v1/configsXYZ",
                "/api/v1/config-templatesXYZ",
                "/api/v1/templatesXYZ",
                "/api/v1/host-simsXYZ",
                "/api/v1/devices/bulkXYZ",
                "/api/v1/config-previewXYZ",
                "/api/v1/previewXYZ",
                "/api/v1/preview.binXYZ",
                "/api/v1/healthXYZ",
                "/api/v1/log-levelXYZ",
                "/api/v1/overviewXYZ",
                "/api/v1/messagesXYZ",
                "/api/v1/auditXYZ",
                "/api/v1/ticketXYZ",
                "/api/v1/eventsXYZ",
                "/api/v2/hostsXYZ",
                "/api/v2/host-templatesXYZ",
                "/api/v2/param-templatesXYZ");

        for (String path : mangled) {
            HttpResponse<String> res = get(path, null);
            assertEquals(404, res.statusCode(), "拼错的路径必须 404: " + path + " → " + res.body());
        }
    }

    /** 拼错的关机路径不能把服务器停掉。 */
    @Test
    void mangledShutdownPathDoesNotShutTheServerDown() throws Exception {
        HttpResponse<String> res = post("/api/v1/shutdownXYZ", null, null);
        assertEquals(404, res.statusCode(), res.body());
        assertEquals(0, this.shutdownCalls, "拼错的路径不能触发停机");

        /* 服务器还活着：真路径仍然能用 */
        assertEquals(200, get("/api/v1/health", null).statusCode());
        assertEquals(0, this.shutdownCalls);
    }

    /** 真正的关机路径仍然工作（别把门焊死）。 */
    @Test
    void exactShutdownPathStillShutsDown() throws Exception {
        assertEquals(200, post("/api/v1/shutdown", null, null).statusCode());
        awaitShutdownCalls(1);
        assertEquals(1, this.shutdownCalls);
    }

    /* ---------- P0-3：跨站写保护不能被 DNS 重绑定绕过 ---------- */

    /** 来源不在白名单的写请求必须被拒。 */
    @Test
    void crossSiteWriteIsRejected() throws Exception {
        HttpResponse<String> res = send(request("POST", "/api/v1/shutdown", null, "https://evil.example"));

        assertEquals(403, res.statusCode(), res.body());
        assertEquals(0, this.shutdownCalls, "跨站写请求不能被执行");
    }

    /**
     * DNS 重绑定：{@code Origin} 的主机名与 {@code Host} 头一致，但那个主机不在白名单。
     *
     * <p>拿请求自己的 {@code Host} 当"同源"基准时，这一对完全相等——写请求畅通无阻。
     * 基准必须是固定的白名单，否则整个跨站写保护形同虚设。</p>
     */
    @Test
    void dnsRebindingWriteIsRejected() throws Exception {
        String raw = rawPost("/api/v1/shutdown", "evil.com", "http://evil.com");

        assertTrue(raw.startsWith("HTTP/1.1 403"), "DNS 重绑定必须被拒: " + raw);
        assertEquals(0, this.shutdownCalls, "DNS 重绑定不能触发停机");
    }

    /** 白名单里的本机来源仍然能写（桌面壳与本机界面不受影响）。 */
    @Test
    void localOriginWriteIsAllowed() throws Exception {
        HttpResponse<String> res = send(request("POST", "/api/v1/shutdown", null,
                "http://127.0.0.1:" + this.server.port()));

        assertEquals(200, res.statusCode(), res.body());
        awaitShutdownCalls(1);
        assertEquals(1, this.shutdownCalls);
    }

    /** Tauri 桌面壳的来源要能用。 */
    @Test
    void tauriOriginWriteIsAllowed() throws Exception {
        HttpResponse<String> res = send(request("POST", "/api/v1/shutdown", null, "tauri://localhost"));

        assertEquals(200, res.statusCode(), res.body());
        awaitShutdownCalls(1);
        assertEquals(1, this.shutdownCalls);
    }

    /** API 与静态资源响应都带基础安全响应头。 */
    @Test
    void responsesCarryBaselineSecurityHeaders() throws Exception {
        HttpResponse<String> api = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/health")).GET().build());
        assertEquals("nosniff", api.headers().firstValue("X-Content-Type-Options").orElse(""));
        assertEquals("SAMEORIGIN", api.headers().firstValue("X-Frame-Options").orElse(""));
        assertEquals("no-referrer", api.headers().firstValue("Referrer-Policy").orElse(""));

        HttpResponse<String> asset = send(
                HttpRequest.newBuilder(URI.create(this.base + "/app.js")).GET().build());
        assertEquals(200, asset.statusCode(), asset.body());
        assertEquals("nosniff", asset.headers().firstValue("X-Content-Type-Options").orElse(""));
        assertEquals("SAMEORIGIN", asset.headers().firstValue("X-Frame-Options").orElse(""));
    }

    /* ---------- P1-7 / P1-58：If-Match 语义 ---------- */

    /** 坏掉的 If-Match 必须回 400，不能当成"没带"。 */
    @Test
    void malformedIfMatchOnSectionsIsBadRequest() throws Exception {
        HttpResponse<String> res = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/configs/line1.json/sections"))
                        .header("Content-Type", "application/json")
                        .header("If-Match", "not-a-timestamp")
                        .PUT(HttpRequest.BodyPublishers.ofString("{\"sections\":{}}"))
                        .build());

        assertEquals(400, res.statusCode(), res.body());
        assertTrue(res.body().contains("bad-if-match"), res.body());
        assertTrue(this.sectionSaves.isEmpty(), "坏掉的 If-Match 不能落到保存逻辑: " + this.sectionSaves);
    }

    /** 整份保存的坏 If-Match 同样回 400（两条路径口径一致）。 */
    @Test
    void malformedIfMatchOnWholeConfigIsBadRequest() throws Exception {
        HttpResponse<String> res = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/configs/line1.json"))
                        .header("If-Match", "garbage")
                        .PUT(HttpRequest.BodyPublishers.ofString("{}"))
                        .build());

        assertEquals(400, res.statusCode(), res.body());
        assertTrue(res.body().contains("bad-if-match"), res.body());
    }

    /** 配置读接口要回标准 ETag，且这个 ETag 能原样当 If-Match 带回来。 */
    @Test
    void configReadReturnsEtagThatCanBeSentBack() throws Exception {
        HttpResponse<String> read = get("/api/v1/configs/line1.json", null);
        assertEquals(200, read.statusCode(), read.body());

        String etag = read.headers().firstValue("ETag").orElse("");
        assertFalse(etag.isEmpty(), "配置读接口要带 ETag");
        assertTrue(etag.startsWith("\"") && etag.endsWith("\""), "ETag 要是标准的带引号形式: " + etag);

        HttpResponse<String> save = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/configs/line1.json/sections"))
                        .header("Content-Type", "application/json")
                        .header("If-Match", etag)
                        .PUT(HttpRequest.BodyPublishers.ofString("{\"sections\":{}}"))
                        .build());
        assertEquals(200, save.statusCode(), save.body());
        assertEquals(List.of("line1.json|" + MODIFIED_MS + "|false"), this.sectionSaves);
    }

    /** 旧前端发的是裸毫秒：仍然要认（不能把现有界面打死）。 */
    @Test
    void legacyBareMillisecondIfMatchStillWorks() throws Exception {
        HttpResponse<String> save = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/configs/line1.json/sections"))
                        .header("Content-Type", "application/json")
                        .header("If-Match", String.valueOf(MODIFIED_MS))
                        .PUT(HttpRequest.BodyPublishers.ofString("{\"sections\":{}}"))
                        .build());

        assertEquals(200, save.statusCode(), save.body());
        assertEquals(List.of("line1.json|" + MODIFIED_MS + "|false"), this.sectionSaves);
    }

    /* ---------- P1-9：校验端点不能回配置正文 ---------- */

    /** GET 打到校验子路径上不能拿到配置正文。 */
    @Test
    void validatePathNeverReturnsTheConfigDocument() throws Exception {
        HttpResponse<String> res = get("/api/v1/configs/line1.json/validate", null);

        assertEquals(400, res.statusCode(), res.body());
        assertFalse(res.body().contains("秘密"), "校验端点不能回配置正文: " + res.body());
    }

    /** POST 校验只回校验结果。 */
    @Test
    void validateReturnsOnlyTheResult() throws Exception {
        HttpResponse<String> res = post("/api/v1/configs/line1.json/validate", null, "{\"x\":1}");

        assertEquals(200, res.statusCode(), res.body());
        assertTrue(res.body().contains("\"valid\":true"), res.body());
        assertFalse(res.body().contains("秘密"), "校验端点不能回配置正文: " + res.body());
    }

    /* ---------- P1-55：超长正文回 413 ---------- */

    @Test
    void oversizedBodyIsPayloadTooLarge() throws Exception {
        String huge = "{\"name\":\"" + "x".repeat(HttpSupport.MAX_BODY_BYTES) + "\"}";
        HttpResponse<String> res = post("/api/v1/sessions", null, huge);

        assertEquals(413, res.statusCode(), res.body());
        assertTrue(res.body().contains("body-too-large"), res.body());
    }

    /* ---------- P1-8：慢速正文是 408，不是 413 ---------- */

    /**
     * 对端一直慢慢发：这是"读超时"，不是"发得太多"。
     *
     * <p>两者的处置完全不同：413 让客户端减小载荷，408 让客户端重试。
     * 混成一个状态码时，客户端只会一直重试同一个慢请求。</p>
     *
     * <p>这里直接测 {@code readBody}：JDK 的 HttpServer 会等请求体读完才把响应
     * 写回去，半截正文那种情形下客户端根本收不到状态码——但服务端仍必须
     * 把两种情况分开判。</p>
     */
    @Test
    void slowBodyIsDistinguishedFromOversizedBody() throws Exception {
        String previous = System.getProperty("secssim.http.readDeadlineMs");
        System.setProperty("secssim.http.readDeadlineMs", "200");
        try {
            /* 太大：正文超过上限 → BodyTooLargeException（对外回 413） */
            HttpExchange oversized = new FakeExchange(new java.io.ByteArrayInputStream(
                    new byte[HttpSupport.MAX_BODY_BYTES + 16]));
            assertThrows(HttpSupport.BodyTooLargeException.class,
                    () -> HttpSupport.readBody(oversized, HttpSupport.MAX_BODY_BYTES),
                    "超长正文必须报 body-too-large");

            /* 太慢：每次只给一个字节，拖过读截止时间 → BodyReadTimeoutException（对外回 408） */
            HttpExchange slow = new FakeExchange(new SlowInputStream());
            assertThrows(HttpSupport.BodyReadTimeoutException.class,
                    () -> HttpSupport.readBody(slow, HttpSupport.MAX_BODY_BYTES),
                    "慢速正文必须报 request-timeout，不能与超长混为一谈");
        } finally {
            if (previous == null) {
                System.clearProperty("secssim.http.readDeadlineMs");
            } else {
                System.setProperty("secssim.http.readDeadlineMs", previous);
            }
        }
    }

    /** 每次只吐一个字节的输入流：模拟"声明很多、慢慢发"的慢速正文。 */
    private static final class SlowInputStream extends java.io.InputStream {

        private int served;

        @Override
        public int read() throws IOException {
            if (this.served >= 64) {
                return -1;
            }
            this.served += 1;
            try {
                Thread.sleep(30L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return -1;
            }
            return 'x';
        }
    }

    /** 最小 HttpExchange 桩：只实现 readBody 用得到的那几个方法。 */
    private static final class FakeExchange extends com.sun.net.httpserver.HttpExchange {

        private final com.sun.net.httpserver.Headers requestHeaders =
                new com.sun.net.httpserver.Headers();
        private final com.sun.net.httpserver.Headers responseHeaders =
                new com.sun.net.httpserver.Headers();
        private final java.io.InputStream body;

        FakeExchange(java.io.InputStream body) {
            this.body = body;
        }

        @Override
        public com.sun.net.httpserver.Headers getRequestHeaders() {
            return this.requestHeaders;
        }

        @Override
        public com.sun.net.httpserver.Headers getResponseHeaders() {
            return this.responseHeaders;
        }

        @Override
        public URI getRequestURI() {
            return URI.create("/api/v1/sessions");
        }

        @Override
        public String getRequestMethod() {
            return "POST";
        }

        @Override
        public com.sun.net.httpserver.HttpContext getHttpContext() {
            return null;
        }

        @Override
        public void close() {
            /* 桩 */
        }

        @Override
        public java.io.InputStream getRequestBody() {
            return this.body;
        }

        @Override
        public java.io.OutputStream getResponseBody() {
            return java.io.OutputStream.nullOutputStream();
        }

        @Override
        public void sendResponseHeaders(int rCode, long contentLen) {
            /* 桩 */
        }

        @Override
        public InetSocketAddress getRemoteAddress() {
            return new InetSocketAddress("127.0.0.1", 1);
        }

        @Override
        public int getResponseCode() {
            return 0;
        }

        @Override
        public InetSocketAddress getLocalAddress() {
            return new InetSocketAddress("127.0.0.1", 2);
        }

        @Override
        public String getProtocol() {
            return "HTTP/1.1";
        }

        @Override
        public Object getAttribute(String name) {
            return null;
        }

        @Override
        public void setAttribute(String name, Object value) {
            /* 桩 */
        }

        @Override
        public void setStreams(java.io.InputStream in, java.io.OutputStream out) {
            /* 桩 */
        }

        @Override
        public com.sun.net.httpserver.HttpPrincipal getPrincipal() {
            return null;
        }
    }

    /* ---------- P1-57：405 必须带 Allow ---------- */

    @Test
    void methodNotAllowedCarriesAllowHeader() throws Exception {
        assertAllow("GET, HEAD", request("PATCH", "/api/v1/health", null, null));
        assertAllow("POST", request("GET", "/api/v1/shutdown", null, null));
        assertAllow("GET, POST", request("DELETE", "/api/v1/sessions", null, null));
        assertAllow("GET", request("POST", "/api/v1/overview", null, null));
        assertAllow("GET, POST", request("DELETE", "/api/v2/hosts", null, null));
        assertAllow("GET, PUT", request("DELETE", "/api/v1/log-level", null, null));
        assertAllow("GET", request("POST", "/api/v1/preview", null, null));
    }

    private void assertAllow(String expected, HttpRequest request) throws Exception {
        HttpResponse<String> res = send(request);
        assertEquals(405, res.statusCode(), res.body());
        assertEquals(expected, res.headers().firstValue("Allow").orElse(""),
                "405 必须带 Allow 头（RFC 9110 §15.5.6）");
    }

    /* ---------- P1-61：带点的客户端路由要回 index.html ---------- */

    @Test
    void dottedClientRouteFallsBackToIndex() throws Exception {
        HttpResponse<String> res = get("/device/lot.1", null);

        assertEquals(200, res.statusCode(), res.body());
        assertTrue(res.body().contains("<html>ok</html>"), res.body());
    }

    /** 真·静态资源打不中还是要 404，不能拿 HTML 冒充脚本。 */
    @Test
    void missingAssetIsStillNotFound() throws Exception {
        assertEquals(200, get("/app.js", null).statusCode(), "存在的静态资源照常回");
        assertEquals(404, get("/missing.css", null).statusCode(), "打不中的静态资源要 404");
        assertEquals(404, get("/missing.js", null).statusCode(), "打不中的脚本要 404");
    }

    /* ---------- 辅助 ---------- */

    private HttpRequest request(String method, String path, String body, String origin) {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(this.base + path))
                .timeout(Duration.ofSeconds(10))
                .method(method, body == null
                        ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        if (origin != null) {
            builder.header("Origin", origin);
        }
        return builder.build();
    }

    private HttpResponse<String> get(String path, String origin) throws Exception {
        return send(request("GET", path, null, origin));
    }

    private HttpResponse<String> post(String path, String origin, String body) throws Exception {
        return send(request("POST", path, body, origin));
    }

    private HttpResponse<String> send(HttpRequest request) throws Exception {
        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }

    /** 裸 socket 发包：HttpClient 不允许改 Host 头，重绑定场景只能用这个。 */
    private String rawPost(String path, String host, String origin) throws Exception {
        try (Socket socket = new Socket("127.0.0.1", this.server.port())) {
            socket.setSoTimeout(5_000);
            OutputStream out = socket.getOutputStream();
            out.write(("POST " + path + " HTTP/1.1\r\n"
                    + "Host: " + host + "\r\n"
                    + "Origin: " + origin + "\r\n"
                    + "Content-Length: 0\r\n"
                    + "Connection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            out.flush();
            return new String(socket.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
