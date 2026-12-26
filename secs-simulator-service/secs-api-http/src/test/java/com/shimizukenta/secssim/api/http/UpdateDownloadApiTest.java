package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * 安装包下载端点的 HTTP 契约（{@code POST /api/v2/system/update/download}）。
 *
 * <p>下载会改本机状态，所以要落审计；请求体必须是带 {@code asset} 的对象；
 * 上下文不支持时回 503 而不是假装成功。</p>
 */
class UpdateDownloadApiTest {

    private HttpApiServer server;
    private String base;
    private final List<String> requested = new ArrayList<>();
    private final List<String> audits = new ArrayList<>();
    private UpdateCheckResult result;

    @BeforeEach
    void startServer() throws IOException {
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
                /* 这个测试只打下载端点，不停机 */
            }

            @Override
            public UpdateCheckResult updateDownload(String assetName) {
                requested.add(assetName);
                return result;
            }
        };
        this.result = new UpdateCheckResult(200,
                "{\"ok\":true,\"name\":\"setup.exe\",\"path\":\"/tmp/setup.exe\",\"size\":10,\"sha256\":\"ab\"}");
        AuditSink audit = (actor, role, action, target, detail) ->
                this.audits.add(action + ":" + target + ":" + detail);
        this.server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0),
                AccessControl.open(), context, null, null, null, audit);
        this.base = "http://127.0.0.1:" + this.server.port();
    }

    @AfterEach
    void stopServer() {
        this.server.close();
    }

    @Test
    void downloadsTheNamedAssetAndAuditsIt() throws Exception {
        HttpResponse<String> response = post("{\"asset\":\"setup.exe\"}");

        assertEquals(200, response.statusCode(), response.body());
        assertEquals(List.of("setup.exe"), this.requested);
        assertTrue(this.audits.contains("update-download:setup.exe:ok"), this.audits.toString());
    }

    @Test
    void failureFromTheContextIsPassedThroughAndAudited() throws Exception {
        this.result = new UpdateCheckResult(502,
                "{\"ok\":false,\"error\":\"update-download-failed\",\"message\":\"下载失败\"}");

        HttpResponse<String> response = post("{\"asset\":\"setup.exe\"}");

        assertEquals(502, response.statusCode());
        assertTrue(this.audits.contains("update-download:setup.exe:failed"), this.audits.toString());
    }

    @Test
    void missingAssetOrNonObjectBodyIsBadRequest() throws Exception {
        assertEquals(400, post("{}").statusCode());
        assertEquals(400, post("{\"asset\":\"  \"}").statusCode());
        assertEquals(400, post("[1]").statusCode());
        assertEquals(400, post("{\"asset\":").statusCode());
        assertTrue(this.requested.isEmpty(), this.requested.toString());
    }

    @Test
    void onlyPostIsAllowed() throws Exception {
        HttpResponse<String> response = send(HttpRequest.newBuilder(
                        URI.create(this.base + "/api/v2/system/update/download"))
                .GET());

        assertEquals(405, response.statusCode());
        assertTrue(this.requested.isEmpty());
    }

    @Test
    void unsupportedContextAnswers503() throws Exception {
        this.result = null;

        HttpResponse<String> response = post("{\"asset\":\"setup.exe\"}");

        assertEquals(503, response.statusCode(), response.body());
    }

    private HttpResponse<String> post(String body) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + "/api/v2/system/update/download"))
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)));
    }

    private HttpResponse<String> send(HttpRequest.Builder builder) throws Exception {
        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(builder.timeout(Duration.ofSeconds(10)).build(),
                        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }
}
