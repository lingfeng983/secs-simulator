package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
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
 * 区域分组接口：{@code GET/PUT /api/v1/ui/regions}。
 *
 * <p>分组从浏览器偏好改为落库，要盯住三件事：没保存过时 GET 仍给可用形状、
 * PUT 入库前把脏数据清洗掉（而不是原样存下让界面崩），以及保存成功会留一条审计。</p>
 */
class UiRegionsApiTest {

    private HttpApiServer server;
    private String base;
    private volatile String stored;
    private final List<String> audits = new ArrayList<>();

    @BeforeEach
    void startServer() throws IOException {
        ApiContext context = new ApiContext() {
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
            public String regionsJson() {
                return UiRegionsApiTest.this.stored;
            }

            @Override
            public boolean saveRegions(String json) {
                UiRegionsApiTest.this.stored = json;
                return true;
            }
        };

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
    void getReturnsDefaultWhenNothingSaved() throws Exception {
        HttpResponse<String> response = get("/api/v1/ui/regions");

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"names\":[\"Default\"]"), response.body());
        assertTrue(response.body().contains("\"devices\":{}"), response.body());
        assertTrue(response.body().contains("\"hosts\":{}"), response.body());
    }

    @Test
    void putStoresNormalizedRegions() throws Exception {
        HttpResponse<String> response = put("/api/v1/ui/regions",
                "{\"names\":[\"产线A\"],\"devices\":{\"line1.json\":\"产线A\"},"
                        + "\"hosts\":{\"h_1\":\" 产线A \"}}");

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(this.stored.contains("\"names\":[\"Default\",\"产线A\"]"), this.stored);
        assertTrue(this.stored.contains("\"line1.json\":\"产线A\""), this.stored);
        /* 分组值去空白后入库，界面显示的与库里的一致 */
        assertTrue(this.stored.contains("\"h_1\":\"产线A\""), this.stored);
        assertTrue(this.audits.stream().anyMatch(entry -> entry.startsWith("regions-save:ui:")),
                this.audits.toString());
    }

    @Test
    void dirtyEntriesAreDroppedInsteadOfStored() throws Exception {
        HttpResponse<String> response = put("/api/v1/ui/regions",
                "{\"names\":[\"产线A\",123,{\"x\":1}],\"devices\":{\"line1.json\":456,"
                        + "\"\":\"产线B\"},\"hosts\":{}}");

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(this.stored.contains("\"names\":[\"Default\",\"产线A\"]"), this.stored);
        assertTrue(this.stored.contains("\"devices\":{}"), this.stored);
    }

    @Test
    void overlongRegionNameIsTruncated() throws Exception {
        String longName = "区".repeat(40);

        assertEquals(200, put("/api/v1/ui/regions",
                "{\"names\":[\"" + longName + "\"]}").statusCode());
        assertTrue(this.stored.contains("区".repeat(32)), this.stored);
        assertTrue(!this.stored.contains("区".repeat(33)), this.stored);
    }

    @Test
    void regionOnlyInAssignmentsStillShowsUpInNames() throws Exception {
        /* 旧数据可能只记了归属没记目录：下拉里也得能看到这个分组 */
        assertEquals(200, put("/api/v1/ui/regions",
                "{\"names\":[],\"devices\":{\"line1.json\":\"产线B\"}}").statusCode());
        assertTrue(this.stored.contains("\"names\":[\"Default\",\"产线B\"]"), this.stored);
    }

    @Test
    void wrongShapesAreRejectedWithoutTouchingStoredValue() throws Exception {
        assertEquals(400, put("/api/v1/ui/regions", "{\"names\":\"产线A\"}").statusCode());
        assertEquals(400, put("/api/v1/ui/regions", "{\"devices\":[]}").statusCode());
        assertEquals(400, put("/api/v1/ui/regions", "[]").statusCode());
        assertNull(this.stored, "被拒的请求不该落库: " + this.stored);
    }

    @Test
    void wrongMethodIsNotAllowed() throws Exception {
        HttpResponse<String> response = send(HttpRequest.newBuilder(URI.create(this.base + "/api/v1/ui/regions"))
                .method("PATCH", HttpRequest.BodyPublishers.ofString("{}")));

        assertEquals(405, response.statusCode(), response.body());
        assertEquals("GET, PUT", response.headers().firstValue("Allow").orElse(""));
    }

    @Test
    void pathWithSuffixIsNotFound() throws Exception {
        assertEquals(404, get("/api/v1/ui/regions-x").statusCode());
    }

    private HttpResponse<String> get(String path) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path)).GET());
    }

    private HttpResponse<String> put(String path, String body) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path))
                .PUT(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)));
    }

    private HttpResponse<String> send(HttpRequest.Builder builder) throws Exception {
        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(builder.timeout(Duration.ofSeconds(10)).build(),
                        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }
}
