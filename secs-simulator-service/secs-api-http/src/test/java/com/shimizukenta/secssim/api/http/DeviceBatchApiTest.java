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

import com.shimizukenta.secssim.api.http.ApiContextSessionOps.DeviceBatchResult;

/**
 * 批量动作端点的 HTTP 契约（{@code POST /api/v2/devices/batch}）。
 *
 * <p>批量动作的价值是"一次请求、逐项结果"：这里验证请求体校验（动作名、目标清单、
 * 同步参数）、参数确实传到上下文，以及一条汇总审计——逐项执行逻辑在 runtime 层。</p>
 */
class DeviceBatchApiTest {

    private HttpApiServer server;
    private String base;
    private final List<String> calls = new ArrayList<>();
    private final List<String> audits = new ArrayList<>();
    private DeviceBatchResult result;
    private volatile boolean supported = true;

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
                /* 这个测试只打批量端点，不停机 */
            }

            @Override
            public DeviceBatchResult batchDevicesV2(String action, List<String> devices,
                                                    String source, int portBase, int deviceIdBase) {
                calls.add(action + "|" + String.join(",", devices) + "|" + source
                        + "|" + portBase + "|" + deviceIdBase);
                return supported ? result : null;
            }
        };
        this.result = new DeviceBatchResult("start", 1, 1,
                "{\"ok\":true,\"action\":\"start\",\"succeeded\":1,\"failed\":1,\"results\":[]}");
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
    void batchActionReachesContextAndIsAudited() throws Exception {
        HttpResponse<String> response = post("{\"action\":\"start\",\"devices\":[\"ses_a\",\"ses_b\"]}");

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"action\":\"start\""), response.body());
        assertEquals(List.of("start|ses_a,ses_b||5100|0"), this.calls);
        assertTrue(this.audits.stream().anyMatch(entry ->
                entry.startsWith("device-batch:start:") && entry.contains("count=2")
                        && entry.contains("succeeded=1") && entry.contains("failed=1")),
                this.audits.toString());
    }

    @Test
    void duplicateDevicesAreCollapsed() throws Exception {
        assertEquals(200, post("{\"action\":\"stop\",\"devices\":[\"a\",\"a\",\"b\"]}").statusCode());
        assertEquals(List.of("stop|a,b||5100|0"), this.calls);
    }

    @Test
    void syncConfigCarriesSourceAndRanges() throws Exception {
        assertEquals(200, post("{\"action\":\"sync-config\",\"devices\":[\"a\",\"b\"],"
                + "\"source\":\"a\",\"portBase\":5200,\"deviceIdBase\":3}").statusCode());
        assertEquals(List.of("sync-config|a,b|a|5200|3"), this.calls);
    }

    @Test
    void badRequestsAreRejectedBeforeTouchingContext() throws Exception {
        assertEquals(400, post("{\"action\":\"explode\",\"devices\":[\"a\"]}").statusCode());
        assertEquals(400, post("{\"action\":\"start\"}").statusCode());
        assertEquals(400, post("{\"action\":\"start\",\"devices\":[]}").statusCode());
        assertEquals(400, post("{\"action\":\"start\",\"devices\":\"a\"}").statusCode());
        assertEquals(400, post("{\"action\":\"sync-config\",\"devices\":[\"a\"]}").statusCode());
        assertEquals(400, post("{\"action\":\"sync-config\",\"devices\":[\"a\"],"
                + "\"source\":\"a\",\"portBase\":0}").statusCode());
        assertEquals(400, post("{\"action\":\"sync-config\",\"devices\":[\"a\"],"
                + "\"source\":\"a\",\"deviceIdBase\":-1}").statusCode());
        assertTrue(this.calls.isEmpty(), this.calls.toString());
    }

    @Test
    void tooManyDevicesAreRejected() throws Exception {
        StringBuilder body = new StringBuilder("{\"action\":\"start\",\"devices\":[");
        for (int i = 0; i <= 500; i++) {
            if (i > 0) {
                body.append(',');
            }
            body.append("\"d").append(i).append('"');
        }
        body.append("]}");

        assertEquals(400, post(body.toString()).statusCode());
        assertTrue(this.calls.isEmpty());
    }

    @Test
    void unsupportedBatchIsMethodNotAllowed() throws Exception {
        this.supported = false;
        HttpResponse<String> response = post("{\"action\":\"start\",\"devices\":[\"a\"]}");

        assertEquals(405, response.statusCode(), response.body());
        assertTrue(this.audits.isEmpty(), this.audits.toString());
    }

    @Test
    void deleteStillMeansDeviceDestroyWithoutBatchBody() throws Exception {
        /* "batch" 同时也是合法的设备标识：DELETE 不能被批量端点吃掉 */
        HttpResponse<String> response = send(HttpRequest.newBuilder(
                        URI.create(this.base + "/api/v2/devices/batch"))
                .DELETE());

        assertEquals(404, response.statusCode(), response.body());
        assertTrue(this.calls.isEmpty(), "DELETE 不该走批量端点: " + this.calls);
    }

    private HttpResponse<String> post(String body) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + "/api/v2/devices/batch"))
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
