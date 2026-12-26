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
 * 创建演示设备端点的 HTTP 契约（{@code POST /api/v2/devices/demo}）。
 *
 * <p>这里只验三件事：空体等于「每种各建一台」、类型原样传给上下文、
 * 一台都没建成时状态码要说清是调用方传错了（400）还是建不出来（422）。
 * 名字与端口的挑选在 runtime 层。</p>
 */
class DemoDeviceApiTest {

    private HttpApiServer server;
    private String base;
    private final List<String> calls = new ArrayList<>();
    private final List<String> audits = new ArrayList<>();
    private DemoDevice.Result result;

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
                /* 这个测试只打演示端点，不停机 */
            }

            @Override
            public DemoDevice.Result createDemoDevices(String kind) {
                calls.add(kind);
                return result;
            }
        };
        this.result = new DemoDevice.Result(
                List.of(new DemoDevice.Created("demo-etch.json", "demo-etch", 15730, 10, "etch", "刻蚀演示")),
                List.of());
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
    void emptyBodyMeansEveryKindAndIsAudited() throws Exception {
        HttpResponse<String> response = send(HttpRequest.newBuilder(
                        URI.create(this.base + "/api/v2/devices/demo"))
                .POST(HttpRequest.BodyPublishers.noBody()));

        assertEquals(201, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"name\":\"demo-etch.json\""), response.body());
        assertEquals(List.of(""), this.calls);
        assertTrue(this.audits.stream().anyMatch(entry ->
                entry.startsWith("device-demo-create:all:") && entry.contains("created=1")),
                this.audits.toString());
    }

    @Test
    void kindIsPassedThrough() throws Exception {
        assertEquals(201, post("{\"kind\":\"cvd\"}").statusCode());
        assertEquals(List.of("cvd"), this.calls);
    }

    @Test
    void unknownKindIsBadRequest() throws Exception {
        this.result = new DemoDevice.Result(List.of(),
                List.of(new DemoDevice.Failed("nope", "unknown-kind", "未知演示类型")));

        HttpResponse<String> response = post("{\"kind\":\"nope\"}");

        assertEquals(400, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"error\":\"unknown-kind\""), response.body());
    }

    @Test
    void nothingCreatedIsUnprocessable() throws Exception {
        this.result = new DemoDevice.Result(List.of(),
                List.of(new DemoDevice.Failed("etch", "failed", "找不到空闲端口")));

        assertEquals(422, post("{\"kind\":\"etch\"}").statusCode());
    }

    @Test
    void bodyMustBeAnObject() throws Exception {
        assertEquals(400, post("[1]").statusCode());
        assertEquals(400, post("{\"kind\":").statusCode());
        assertTrue(this.calls.isEmpty(), this.calls.toString());
    }

    private HttpResponse<String> post(String body) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + "/api/v2/devices/demo"))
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
