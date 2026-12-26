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
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * 远程更新接口：{@code GET /api/v2/system/update}。
 *
 * <p>关注四件事：结果原样透传（200/502 由运行时决定）、{@code refresh} 只认约定的布尔写法、
 * 非 GET 与多余路径后缀被拦下、未装配更新检查的上下文返回 503 而不是发起网络请求。</p>
 */
class UpdateApiTest {

    private static final String OK_JSON = "{\"ok\":true,\"currentVersion\":\"3.7.1\","
            + "\"latestVersion\":\"3.8.0\",\"updateAvailable\":true}";

    private HttpApiServer server;
    private String base;

    @AfterEach
    void stopServer() {
        if (this.server != null) {
            this.server.close();
        }
    }

    @Test
    void returnsCheckResultAndPassesRefreshFlag() throws Exception {
        AtomicBoolean lastForce = new AtomicBoolean(false);
        start(contextWithResult(force -> {
            lastForce.set(force);
            return new UpdateCheckResult(200, OK_JSON);
        }));

        HttpResponse<String> response = get("/api/v2/system/update");
        assertEquals(200, response.statusCode(), response.body());
        assertEquals(OK_JSON, response.body());
        assertFalse(lastForce.get());

        get("/api/v2/system/update?refresh=1");
        assertTrue(lastForce.get());

        get("/api/v2/system/update?refresh=true");
        assertTrue(lastForce.get());

        get("/api/v2/system/update?refresh=0");
        assertFalse(lastForce.get());

        get("/api/v2/system/update?refresh=false");
        assertFalse(lastForce.get());
    }

    @Test
    void rejectsUnknownRefreshValue() throws Exception {
        AtomicInteger calls = new AtomicInteger();
        start(contextWithResult(force -> {
            calls.incrementAndGet();
            return new UpdateCheckResult(200, OK_JSON);
        }));

        HttpResponse<String> response = get("/api/v2/system/update?refresh=maybe");
        assertEquals(400, response.statusCode(), response.body());
        assertTrue(response.body().contains("bad-refresh"), response.body());
        assertEquals(0, calls.get(), "非法参数不该触发更新检查");
    }

    @Test
    void passesThroughUpstreamFailureStatus() throws Exception {
        start(contextWithResult(force -> new UpdateCheckResult(502,
                "{\"ok\":false,\"error\":\"update-check-failed\",\"message\":\"GitHub 访问受限\"}")));

        HttpResponse<String> response = get("/api/v2/system/update");
        assertEquals(502, response.statusCode(), response.body());
        assertTrue(response.body().contains("update-check-failed"), response.body());
    }

    @Test
    void returns503WhenContextHasNoUpdateChecker() throws Exception {
        start(new ApiContext() {
            @Override
            public String mode() {
                return "server";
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
                /* 本测试用不上 */
            }
        });

        HttpResponse<String> response = get("/api/v2/system/update");
        assertEquals(503, response.statusCode(), response.body());
        assertTrue(response.body().contains("update-check-unavailable"), response.body());
    }

    @Test
    void nonGetIsMethodNotAllowed() throws Exception {
        start(contextWithResult(force -> new UpdateCheckResult(200, OK_JSON)));

        HttpResponse<String> response = send(HttpRequest.newBuilder(URI.create(this.base + "/api/v2/system/update"))
                .POST(HttpRequest.BodyPublishers.ofString("{}")));
        assertEquals(405, response.statusCode(), response.body());
        assertEquals("GET", response.headers().firstValue("Allow").orElse(""));
    }

    @Test
    void pathWithSuffixIsNotFound() throws Exception {
        start(contextWithResult(force -> new UpdateCheckResult(200, OK_JSON)));
        assertEquals(404, get("/api/v2/system/update-x").statusCode());
    }

    private interface UpdateHandler {
        UpdateCheckResult check(boolean force);
    }

    private ApiContext contextWithResult(UpdateHandler handler) {
        return new ApiContext() {
            @Override
            public String mode() {
                return "server";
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
                /* 本测试用不上 */
            }

            @Override
            public UpdateCheckResult updateCheck(boolean force) {
                return handler.check(force);
            }
        };
    }

    private void start(ApiContext context) throws IOException {
        this.server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0),
                AccessControl.open(), context, null, null, null, null);
        this.base = "http://127.0.0.1:" + this.server.port();
    }

    private HttpResponse<String> get(String path) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path)).GET());
    }

    private HttpResponse<String> send(HttpRequest.Builder builder) throws Exception {
        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(builder.timeout(Duration.ofSeconds(10)).build(),
                        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }
}
