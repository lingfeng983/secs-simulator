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
 * 用户名声明与编辑占用的 HTTP 契约。
 *
 * <p>要验的三件事：声明的名字进审计（而不是清一色的 {@code local}）、名字会被规整
 * （空白/控制字符/超长）、编辑占用的三个端点各走各的方法。
 * 「声明的名字可以随便填」是设计取舍而不是漏洞——本工具不做鉴权（ADR-0023）。</p>
 */
class EditingApiTest {

    private HttpApiServer server;
    private String base;
    private final List<String> claims = new ArrayList<>();
    private final List<String> releases = new ArrayList<>();
    private final List<String> auditActors = new ArrayList<>();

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
                /* 这个测试只打编辑占用与演示端点，不停机 */
            }

            @Override
            public String editingListJson() {
                return "{\"items\":[{\"device\":\"demo-etch\",\"actor\":\"张三\",\"since\":1,\"expiresAt\":2}]}";
            }

            @Override
            public String editingClaimJson(String device, String actor) {
                claims.add(device + "|" + actor);
                return "{\"ok\":true,\"device\":\"" + device + "\",\"actor\":\"" + actor + "\"}";
            }

            @Override
            public void editingRelease(String device, String actor) {
                releases.add(device + "|" + actor);
            }

            @Override
            public DemoDevice.Result createDemoDevices(String kind) {
                return new DemoDevice.Result(List.of(), List.of());
            }
        };
        AuditSink audit = (actor, role, action, target, detail) -> this.auditActors.add(actor);
        this.server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0),
                AccessControl.open(), context, null, null, null, audit);
        this.base = "http://127.0.0.1:" + this.server.port();
    }

    @AfterEach
    void stopServer() {
        this.server.close();
    }

    @Test
    void declaredNameReachesTheAuditRecord() throws Exception {
        HttpResponse<String> response = send("POST", "/api/v2/devices/demo", "{\"kind\":\"etch\"}", "张三");

        assertEquals(422, response.statusCode(), response.body());
        assertEquals(List.of("张三"), this.auditActors);
    }

    @Test
    void withoutADeclaredNameTheActorStaysLocal() throws Exception {
        send("POST", "/api/v2/devices/demo", "{\"kind\":\"etch\"}", null);

        assertEquals(List.of("local"), this.auditActors);
    }

    @Test
    void claimUsesTheDeclaredName() throws Exception {
        HttpResponse<String> response = send("POST", "/api/v2/devices/demo-etch/editing", null, "张三");

        assertEquals(200, response.statusCode(), response.body());
        assertEquals(List.of("demo-etch|张三"), this.claims);
    }

    @Test
    void releaseUsesTheDeclaredNameAndIsIdempotent() throws Exception {
        assertEquals(200, send("DELETE", "/api/v2/devices/demo-etch/editing", null, "张三").statusCode());
        assertEquals(200, send("DELETE", "/api/v2/devices/demo-etch/editing", null, "张三").statusCode());

        assertEquals(List.of("demo-etch|张三", "demo-etch|张三"), this.releases);
    }

    @Test
    void declaredNameIsNormalized() throws Exception {
        send("POST", "/api/v2/devices/demo-etch/editing", null, "  张三   四  ");
        send("POST", "/api/v2/devices/demo-etch/editing", null, "x".repeat(60));

        assertEquals(List.of("demo-etch|张三 四", "demo-etch|" + "x".repeat(40)), this.claims);
    }

    @Test
    void listIsReadOnly() throws Exception {
        HttpResponse<String> response = send("GET", "/api/v2/devices/editing", null, null);

        assertEquals(200, response.statusCode());
        assertTrue(response.body().contains("\"actor\":\"张三\""), response.body());
        assertEquals(405, send("POST", "/api/v2/devices/editing", null, null).statusCode());
        assertEquals(405, send("GET", "/api/v2/devices/demo-etch/editing", null, null).statusCode());
    }

    private HttpResponse<String> send(String method, String path, String body, String actor) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(this.base + path))
                .timeout(Duration.ofSeconds(10));
        if (actor != null) {
            /* 浏览器与 java.net.http 都不让请求头带非 Latin-1 字符：中文名字先编码再发 */
            builder.header("X-Secs-Actor", java.net.URLEncoder.encode(actor, StandardCharsets.UTF_8));
        }
        if (body == null) {
            builder.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            builder.method(method, HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        }
        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(builder.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }
}
