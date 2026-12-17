package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * HTTP 层的行为：鉴权、路由、状态码。
 *
 * <p>用桩 {@link ApiContext} 而不是真会话，因为这个测试要证明的是
 * "HTTP 层把结果映射成了正确的状态码"，与会话内部无关。
 * </p>
 */
class HttpApiServerTest {


    private HttpApiServer server;
    private String base;
    private final List<String> triggered = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> alarms = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> batchRequests = new java.util.concurrent.CopyOnWriteArrayList<>();
    private TriggerOutcome outcome = TriggerOutcome.OK;
    private final List<String> created = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> disconnected = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> reloaded = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> messageQueries = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> sentSml = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<String> auditEntries = new java.util.concurrent.CopyOnWriteArrayList<>();
    private SessionOutcome createResult = SessionOutcome.OK;
    private boolean messagesAvailable = true;
    /* 服务端线程自增、测试线程读取：必须可见，否则偶发读到 0（CI 上实证） */
    private volatile int shutdownCalls;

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
                HttpApiServerTest.this.shutdownCalls += 1;
            }

            @Override
            public String sessionsJson() {
                return "[{\"id\":\"s1\",\"state\":\"OPEN\"}]";
            }

            @Override
            public String hostSimsJson() {
                return "{\"hosts\":[{\"id\":\"host-1\",\"open\":true}]}";
            }

            @Override
            public String burstHost(String hostId, String requestJson) {
                if ("missing".equals(hostId)) {
                    return null;
                }
                if (requestJson.contains("\"status\":true")) {
                    return "{\"ok\":true,\"running\":false,\"accepted\":false}";
                }
                if (requestJson.contains("\"kind\":\"ceid\"") || requestJson.contains("\"kind\":\"alarm\"")) {
                    return "{\"ok\":false,\"error\":\"unsupported-kind\"}";
                }
                if (requestJson.contains("\"count\":0")) {
                    return "{\"ok\":false,\"error\":\"count-out-of-range\"}";
                }
                return "{\"ok\":true,\"accepted\":true,\"running\":true,\"count\":3,"
                        + "\"sent\":0,\"failed\":0,\"skipped\":0,\"aborted\":false,"
                        + "\"durationMs\":0,\"latencyP50\":0,\"latencyP95\":0,\"latencyMax\":0}";
            }

            @Override
            public SessionOutcome openHostSim(String sessionId, String targetJson, String hostId) {
                return SessionOutcome.OK;
            }

            @Override
            public TriggerOutcome triggerCeidV2(String deviceId, int ceid) {
                if ("missing".equals(deviceId)) {
                    return TriggerOutcome.UNKNOWN_SESSION;
                }
                if ("closed".equals(deviceId)) {
                    return TriggerOutcome.NOT_OPEN;
                }
                triggered.add(deviceId + ":" + ceid);
                return outcome;
            }

            @Override
            public TriggerOutcome triggerAlarmV2(String deviceId, int alid, boolean set,
                                                 String text, int category) {
                if ("missing".equals(deviceId)) {
                    return TriggerOutcome.UNKNOWN_SESSION;
                }
                if ("closed".equals(deviceId)) {
                    return TriggerOutcome.NOT_OPEN;
                }
                alarms.add(deviceId + ":" + alid + ":" + set + ":" + text + ":" + category);
                return outcome;
            }

            @Override
            public String alarmsJson(String sessionId) {
                return "missing".equals(sessionId) ? null : "[{\"alid\":1001}]";
            }

            @Override
            public String alarmsJsonV2(String deviceId) {
                /* v2 约定上下文方法回完整信封（{"alarms":[…]}），HTTP 层只转发 */
                return "missing".equals(deviceId) ? null : "{\"alarms\":[{\"alid\":1001}]}";
            }

            @Override
            public String terminalMessagesJson(String sessionId) {
                return "missing".equals(sessionId) ? null : "[{\"tid\":1,\"text\":\"LINE READY\"}]";
            }

            @Override
            public String catalogJson(String sessionId) {
                return "missing".equals(sessionId)
                        ? null
                        : "{\"ceids\":[{\"ceid\":2001,\"owner\":\"CH1\",\"slot\":\"START\",\"reports\":[]}],"
                                + "\"reports\":[],\"svids\":[{\"svid\":1001,\"owner\":\"CH1\","
                                + "\"slot\":\"TEMP\",\"type\":\"F4\",\"unit\":\"C\"}]}";
            }

            @Override
            public String previewJson(String sessionId, long fromMs, long toMs, int buckets) {
                if ("missing".equals(sessionId)) {
                    return null;
                }
                return "{\"from\":" + fromMs + ",\"to\":" + toMs
                        + ",\"buckets\":" + buckets + ",\"series\":[]}";
            }

            @Override
            public byte[] previewBinary(String sessionId, long fromMs, long toMs, int buckets) {
                if ("missing".equals(sessionId)) {
                    return null;
                }
                return new byte[] {1, 2, 3, 4};
            }

            @Override
            public String configPreviewJson(String text, long fromMs, long toMs, int buckets) {
                return "{\"from\":" + fromMs + ",\"to\":" + toMs
                        + ",\"buckets\":" + buckets + ",\"series\":[]}";
            }

            @Override
            public String messagesJson(int limit, String sessionId, String direction) {
                if (!HttpApiServerTest.this.messagesAvailable) {
                    return null;
                }
                HttpApiServerTest.this.messageQueries.add("json:" + limit + ":" + sessionId + ":" + direction);
                return "{\"messages\":[],\"total\":0,\"limit\":" + limit
                        + ",\"truncated\":false}";
            }

            @Override
            public String messagesJsonl(int limit, String sessionId, String direction) {
                if (!HttpApiServerTest.this.messagesAvailable) {
                    return null;
                }
                HttpApiServerTest.this.messageQueries.add("jsonl:" + limit + ":" + sessionId + ":" + direction);
                return "{\"sessionId\":\"s1\",\"direction\":\"in\"}\n";
            }

            @Override
            public String messagesJson(MessageQuery query) {
                if (query.history()) {
                    if (!HttpApiServerTest.this.messagesAvailable) {
                        return null;
                    }
                    HttpApiServerTest.this.messageQueries.add("history:" + query.hostId() + ":"
                            + query.sessionId() + ":" + query.beforeMs() + ":" + query.beforeSeq()
                            + ":" + query.limit());
                    return "{\"messages\":[],\"total\":0,\"limit\":" + query.limit()
                            + ",\"truncated\":false,\"source\":\"file\"}";
                }
                return this.messagesJson(query.limit(), query.sessionId(), query.direction());
            }

            @Override
            public String messagesJsonl(MessageQuery query) {
                if (query.history()) {
                    if (!HttpApiServerTest.this.messagesAvailable) {
                        return null;
                    }
                    HttpApiServerTest.this.messageQueries.add("history-jsonl:" + query.hostId() + ":"
                            + query.sessionId() + ":" + query.limit());
                    return "{\"sessionId\":\"s1\",\"direction\":\"in\"}\n";
                }
                return this.messagesJsonl(query.limit(), query.sessionId(), query.direction());
            }

            @Override
            public String auditJson(int limit) {
                return "{\"audit\":[{\"actor\":\"local\",\"role\":\"admin\","
                        + "\"action\":\"trigger-ceid\",\"target\":\"s1\"}],\"limit\":" + limit + "}";
            }

            @Override
            public String metricsFragment() {
                return ",\"threads\":7,\"sessions\":2,\"persistFailures\":0";
            }

            @Override
            public String eventsJson(String sessionId) {
                if ("missing".equals(sessionId)) {
                    return null;
                }
                return "{\"events\":[{\"id\":\"beat\",\"ceid\":2001,\"enabled\":true,"
                        + "\"triggerType\":\"periodic\",\"periodMs\":1000,\"jitterMs\":0}]}";
            }

            @Override
            public String sendSml(String sessionId, String sml) {
                if ("missing".equals(sessionId)) {
                    return null;
                }
                if ("closed".equals(sessionId)) {
                    throw new IllegalStateException("not open");
                }
                if ("S1F1 BAD".equals(sml)) {
                    throw new IllegalArgumentException("SML 解析失败: bad");
                }
                HttpApiServerTest.this.sentSml.add(sessionId + ":" + sml);
                return "{\"ok\":true,\"stream\":1,\"function\":1,\"wbit\":true,"
                        + "\"sentSml\":\"<A \\\"HI\\\">\",\"timedOut\":false,"
                        + "\"replySml\":null}";
            }

            @Override
            public SessionOutcome createSession(String configName) {
                HttpApiServerTest.this.created.add(configName);
                return HttpApiServerTest.this.createResult;
            }

            @Override
            public DeviceBatch.Result createDevicesBatch(DeviceBatch.Request request) {
                HttpApiServerTest.this.batchRequests.add(request.prefix()
                        + "|" + request.start() + "|" + request.count() + "|" + request.portBase());
                if ("taken-".equals(request.prefix())) {
                    /* 重名整批拒绝：一台都不建 */
                    return new DeviceBatch.Result(List.of(), List.of(),
                            List.of("taken-1.json"));
                }
                if (request.prefix().contains("/")) {
                    /* 与运行时同一条判据：前缀不能变成路径。桩里只验 HTTP 层把它映射成 400 */
                    return new DeviceBatch.Result(List.of(), List.of(), List.of(),
                            List.of("批次前缀不能含空白、斜杠或引号"));
                }
                List<DeviceBatch.Created> created = new java.util.concurrent.CopyOnWriteArrayList<>();
                for (int i = 0; i < request.count(); i++) {
                    String name = request.prefix() + (request.start() + i) + ".json";
                    created.add(new DeviceBatch.Created(name, request.prefix() + (request.start() + i),
                            request.portBase() + i, 0, "ses_" + i, ""));
                }
                return new DeviceBatch.Result(created, List.of(), List.of());
            }

            @Override
            public SessionOutcome closeSession(String sessionId) {
                return "missing".equals(sessionId) ? SessionOutcome.UNKNOWN_SESSION : SessionOutcome.OK;
            }

            @Override
            public SessionOutcome deviceDisconnectV2(String deviceId) {
                /* v1 的 DELETE 现在走这里：断开不删实体（设计 §2.5） */
                HttpApiServerTest.this.disconnected.add(deviceId);
                return this.closeSession(deviceId);
            }

            @Override
            public SessionOutcome reloadSession(String sessionId) {
                HttpApiServerTest.this.reloaded.add(sessionId);
                if ("missing".equals(sessionId)) {
                    return SessionOutcome.UNKNOWN_SESSION;
                }
                if ("demo".equals(sessionId)) {
                    return SessionOutcome.NOT_RELOADABLE;
                }
                return SessionOutcome.OK;
            }
        };

        AuditSink audit = (actor, role, action, target, detail) ->
                this.auditEntries.add(actor + ":" + role + ":" + action + ":" + target + ":" + detail);
        this.server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0),
                AccessControl.open(), context, null, null, null, audit);
        this.base = "http://127.0.0.1:" + this.server.port();
    }

    @AfterEach
    void stopServer() {
        this.server.close();
    }

    @Test
    void healthExposesDetailsDirectly() throws Exception {
        HttpResponse<String> response = get("/api/v1/health", null);
        assertEquals(200, response.statusCode());
        assertTrue(response.body().contains("\"ok\":true"), response.body());
        assertTrue(response.body().contains("uptimeMs"), response.body());
        assertTrue(response.body().contains("\"mode\":\"integrated\""), response.body());
        assertTrue(response.body().contains("\"version\":\"test\""), response.body());
    }

    @Test
    void sessionsAreDirectlyReachable() throws Exception {
        assertEquals(200, get("/api/v1/sessions", null).statusCode());
    }

    @Test
    void metricsMergeRuntimeFragmentWithStreamCounts() throws Exception {
        HttpResponse<String> response = get("/api/v1/metrics", null);
        assertEquals(200, response.statusCode(), response.body());
        /* 运行时片段原样拼进来，SSE 统计由 HTTP 层补 */
        assertTrue(response.body().contains("\"threads\":7"), response.body());
        assertTrue(response.body().contains("\"sessions\":2"), response.body());
        assertTrue(response.body().contains("\"sse\":{\"connections\":0,\"queuedFrames\":0,\"droppedFrames\":0}"),
                response.body());
        /* 只读端点：POST 必须是 405，而不是当成未知路径 */
        assertEquals(405, post("/api/v1/metrics", null).statusCode());
    }

    @Test
    void sessionsBodyIsForwardedFromContext() throws Exception {
        HttpResponse<String> response = get("/api/v1/sessions", null);
        assertTrue(response.body().contains("\"sessions\":[{\"id\":\"s1\""), response.body());
    }

    @Test
    void triggerAcceptsPostAndReturns202() throws Exception {
        HttpResponse<String> response = post("/api/v2/devices/s1/runtime/ceid/2001", null);
        assertEquals(202, response.statusCode(), response.body());
        assertEquals(List.of("s1:2001"), this.triggered);
    }

    @Test
    void alarmSetIsPostAndClearIsDelete() throws Exception {
        /* v2 用方法表达方向：POST 置位、DELETE 清除；文本与类别走 query */
        HttpResponse<String> set = post("/api/v2/devices/s1/runtime/alarm/1?text=HI&category=4", null);
        assertEquals(202, set.statusCode(), set.body());
        assertEquals(List.of("s1:1:true:HI:4"), this.alarms);

        HttpResponse<String> clear = delete("/api/v2/devices/s1/runtime/alarm/1", null);
        assertEquals(202, clear.statusCode(), clear.body());
        assertEquals(List.of("s1:1:true:HI:4", "s1:1:false::1"), this.alarms);
    }

    @Test
    void triggerRequiresPost() throws Exception {
        assertEquals(405, get("/api/v2/devices/s1/runtime/ceid/2001", null).statusCode());
    }

    @Test
    void unknownSessionIs404() throws Exception {
        /* v2 设备域 404 文案是 device-not-found */
        HttpResponse<String> response = post("/api/v2/devices/missing/runtime/ceid/2001", null);
        assertEquals(404, response.statusCode(), response.body());
        assertTrue(response.body().contains("device-not-found"), response.body());
    }

    @Test
    void notOpenSessionIs409() throws Exception {
        assertEquals(409, post("/api/v2/devices/closed/runtime/ceid/2001", null).statusCode());
    }

    @Test
    void malformedCommandPathIs400() throws Exception {
        assertEquals(400, post("/api/v2/devices/s1/runtime/ceid/not-a-number", null).statusCode());
        assertEquals(400, post("/api/v2/devices/s1/runtime/alarm/not-a-number", null).statusCode());
    }

    /* ---------------- 批量新建设备 ---------------- */

    @Test
    void bulkCreateDevicesNamesThemByPrefixAndSequence() throws Exception {
        String body = "{\"template\":\"etch\",\"prefix\":\"dev-\",\"start\":3,\"count\":3,"
                + "\"portBase\":5100,\"startNow\":true}";
        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/devices/bulk"))
                        .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)),
                null);

        assertEquals(201, response.statusCode(), response.body());
        /* 名字 = 前缀 + 序号，序号从 start 起连续；Device ID 一律 0 */
        assertTrue(response.body().contains("\"name\":\"dev-3.json\""), response.body());
        assertTrue(response.body().contains("\"name\":\"dev-5.json\""), response.body());
        assertTrue(response.body().contains("\"deviceName\":\"dev-3\""), response.body());
        assertTrue(response.body().contains("\"deviceId\":0"), response.body());
        assertEquals(List.of("dev-|3|3|5100"), this.batchRequests,
                "前缀/起始序号/台数/起始端口应原样交给运行时");
    }

    @Test
    void bulkCreateDevicesRejectsTheWholeBatchOnDuplicateName() throws Exception {
        String body = "{\"template\":\"etch\",\"prefix\":\"taken-\",\"start\":1,\"count\":2,"
                + "\"portBase\":5200}";
        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/devices/bulk"))
                        .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)),
                null);

        /* 重名不是"建一部分再报错"：整批回 409，一台都不建 */
        assertEquals(409, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"created\":[]"), response.body());
        assertTrue(response.body().contains("\"conflicts\":[\"taken-1.json\"]"), response.body());
    }

    @Test
    void bulkCreateDevicesRejectsBadParameters() throws Exception {
        String missingPrefix = "{\"template\":\"etch\",\"count\":2,\"portBase\":5300}";
        assertEquals(400, bulkCreate(missingPrefix).statusCode(), "前缀必填");
        assertEquals(400, bulkCreate("{\"prefix\":\"d-\",\"count\":0,\"portBase\":5300}").statusCode(),
                "台数越界");
        assertEquals(400, bulkCreate("{\"prefix\":\"d-\",\"count\":2}").statusCode(), "端口必填");
        assertEquals(400, bulkCreate("{\"prefix\":\"d-\",\"count\":2,\"portBase\":70000}").statusCode(),
                "端口越界");
        /* 前缀带斜杠会让"文件名"跑出配置目录：参数错就回 400（不是 409 的"名字被占"），
           且必须把原因带回来，不能只有状态码 */
        HttpResponse<String> badPrefix = bulkCreate(
                "{\"prefix\":\"dev/1\",\"count\":2,\"portBase\":5300}");
        assertEquals(400, badPrefix.statusCode(), badPrefix.body());
        assertTrue(badPrefix.body().contains("\"problems\":[\""), badPrefix.body());
        /* 非 POST 不是"参数写错"，而是端点不接受这个方法 */
        assertEquals(405, get("/api/v1/devices/bulk", null).statusCode());
    }

    private HttpResponse<String> bulkCreate(String body) throws Exception {
        return send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/devices/bulk"))
                        .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)),
                null);
    }

    @Test
    void unknownSubResourceIs404Not400() throws Exception {
        /* 已删的 v1 端点（实体编辑 + 手动触发）与任何未知子资源都按「端点不存在」
           回 404——接口没了要让调用方知道是端点没了，而不是参数写错。 */
        assertEquals(404, post("/api/v1/sessions/s1/other/2001", null).statusCode());
        assertEquals(404, post("/api/v1/sessions/s1/svids", null).statusCode());
        assertEquals(404, post("/api/v1/sessions/s1/reports", null).statusCode());
        assertEquals(404, post("/api/v1/sessions/s1/ceids", null).statusCode());
        /* 手动触发也已迁 v2：v1 的 ceid/alarm 端点回 404（GET/POST 都一样） */
        assertEquals(404, post("/api/v1/sessions/s1/ceid/2001", null).statusCode());
        assertEquals(404, post("/api/v1/sessions/s1/alarm/1", null).statusCode());
        assertEquals(404, get("/api/v1/sessions/s1/ceid/2001", null).statusCode());
    }

    @Test
    void alarmsAndTerminalQueriesReturnJson() throws Exception {
        HttpResponse<String> alarms = get("/api/v1/sessions/s1/alarms", null);
        assertEquals(200, alarms.statusCode());
        /* v1 alarms 的 200 已从裸数组收敛成 {"alarms":[…],"hint":…} 信封（借废弃期换形状，
           与 v2 /runtime/alarms 同形）。断言有意按新形状写，别"修"回裸数组。 */
        assertTrue(alarms.body().startsWith("{\"alarms\":[{\"alid\":1001}]"), alarms.body());
        assertTrue(alarms.body().contains("\"hint\":\"use GET /api/v2/devices/{id}/runtime/alarms\""),
                alarms.body());
        assertEquals("true", alarms.headers().firstValue("Deprecation").orElse(""),
                "v1 alarms 要能被客户端识别为已废弃");
        assertTrue(alarms.headers().firstValue("Sunset").isPresent(),
                "Sunset 缺失：客户端排不出迁移日期");

        HttpResponse<String> terminal = get("/api/v1/sessions/s1/terminal", null);
        assertEquals(200, terminal.statusCode());
        assertTrue(terminal.body().contains("LINE READY"), terminal.body());
        /* terminal 没有 v2 替代端点：只挂废弃头，响应形状与 hint 都不动 */
        assertEquals("true", terminal.headers().firstValue("Deprecation").orElse(""));
        assertTrue(terminal.headers().firstValue("Sunset").isPresent());

        assertEquals(404, get("/api/v1/sessions/missing/alarms", null).statusCode());
        assertEquals(404, get("/api/v1/sessions/s1/unknown", null).statusCode());
    }

    /**
     * v2 活动报警查询：信封形状、设备不在 404 的文案与 GET-only 门。
     *
     * <p>404 用 v2 的 device-not-found 而不是 v1 的 not-found——v2 设备域
     * 统一用设备语义说话。</p>
     */
    @Test
    void deviceAlarmsV2ReturnsEnvelopeAndMapsUnknownDevice() throws Exception {
        HttpResponse<String> ok = get("/api/v2/devices/s1/runtime/alarms", null);
        assertEquals(200, ok.statusCode(), ok.body());
        assertTrue(ok.body().startsWith("{\"alarms\":[{\"alid\":1001}]"), ok.body());
        assertFalse(ok.body().contains("hint"), "v2 不带迁移 hint：那是 v1 废弃响应的事");

        HttpResponse<String> missing = get("/api/v2/devices/missing/runtime/alarms", null);
        assertEquals(404, missing.statusCode());
        assertTrue(missing.body().contains("device-not-found"), missing.body());
    }

    @Test
    void deviceAlarmsV2IsGetOnly() throws Exception {
        assertEquals(405, post("/api/v2/devices/s1/runtime/alarms", null).statusCode());
        assertEquals(405, delete("/api/v2/devices/s1/runtime/alarms", null).statusCode());
    }

    @Test
    void alarmAcceptsPostAndPassesParams() throws Exception {
        /* v2 用方法表达方向：POST 置位；文本与类别走 query（v1 的 set 参数已不存在） */
        HttpResponse<String> response = post(
                "/api/v2/devices/s1/runtime/alarm/1001?text=HOT&category=2", null);
        assertEquals(202, response.statusCode(), response.body());
        assertEquals(List.of("s1:1001:true:HOT:2"), this.alarms);
    }

    @Test
    void alarmRejectsBadParameters() throws Exception {
        assertEquals(400, post("/api/v2/devices/s1/runtime/alarm/0", null).statusCode());
        assertEquals(400, post("/api/v2/devices/s1/runtime/alarm/x", null).statusCode());
        assertEquals(400, post("/api/v2/devices/s1/runtime/alarm/1001?category=8", null).statusCode());
        assertEquals(400, post("/api/v2/devices/s1/runtime/alarm/1001?category=x", null).statusCode());
        /* SECS-II 的 A 类型只允许 US-ASCII，中文文本在入口就拒 */
        assertEquals(400, post("/api/v2/devices/s1/runtime/alarm/1001?text=%E9%AB%98", null).statusCode());
    }

    @Test
    void alarmMapsSessionState() throws Exception {
        assertEquals(404, post("/api/v2/devices/missing/runtime/alarm/1001", null).statusCode());
        assertEquals(409, post("/api/v2/devices/closed/runtime/alarm/1001", null).statusCode());
    }

    @Test
    void sessionsCanBeCreatedFromConfigName() throws Exception {
        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .POST(HttpRequest.BodyPublishers.ofString("{\"config\":\"demo\"}", StandardCharsets.UTF_8)),
                null);

        assertEquals(201, response.statusCode(), response.body());
        assertEquals(List.of("demo"), this.created);
    }

    @Test
    void createRejectsBadOrMissingBody() throws Exception {
        assertEquals(400, post("/api/v1/sessions", null).statusCode(), "空体没有 config 字段");
        assertEquals(400, send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .POST(HttpRequest.BodyPublishers.ofString("{}", StandardCharsets.UTF_8)), null).statusCode());
        assertEquals(400, send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .POST(HttpRequest.BodyPublishers.ofString("not json", StandardCharsets.UTF_8)),
                null).statusCode());
        assertTrue(this.created.isEmpty(), "参数非法的请求不得产生副作用");
    }

    @Test
    void createMapsConflict() throws Exception {
        this.createResult = SessionOutcome.CONFLICT;

        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .POST(HttpRequest.BodyPublishers.ofString("{\"config\":\"demo\"}", StandardCharsets.UTF_8)),
                null);

        assertEquals(409, response.statusCode(), response.body());
    }

    @Test
    void createRejectsOversizedBody() throws Exception {
        String huge = "{\"config\":\"" + "x".repeat(8192) + "\"}";

        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .POST(HttpRequest.BodyPublishers.ofString(huge, StandardCharsets.UTF_8)),
                null);

        assertEquals(413, response.statusCode(), "超大请求体应被拒绝，而不是把内存喂满");
        assertTrue(response.body().contains("body-too-large"), response.body());
        assertTrue(this.created.isEmpty());
    }

    @Test
    void sessionCanBeClosedWithDelete() throws Exception {
        HttpResponse<String> response = delete("/api/v1/sessions/s1", null);

        assertEquals(200, response.statusCode(), response.body());
        /* 3.0：DELETE 的语义是断开链路，内部转 v2 的 link/disconnect，设备不消失 */
        assertEquals(List.of("s1"), this.disconnected);
        assertTrue(response.body().contains("DISCONNECTED"), response.body());
        assertTrue(response.body().contains("link/disconnect"), "要给迁移提示: " + response.body());
        assertEquals("true",
                response.headers().firstValue("Deprecation").orElse(""),
                "旧端点要能被客户端识别为已废弃");
        assertTrue(response.headers().firstValue("Sunset").isPresent(),
                "Sunset 缺失：客户端排不出迁移日期");
        assertEquals(404, delete("/api/v1/sessions/missing", null).statusCode());
    }

    @Test
    void sessionCanBeReloaded() throws Exception {
        assertEquals(200, post("/api/v1/sessions/s1/reload", null).statusCode());
        assertEquals(List.of("s1"), this.reloaded);
    }

    @Test
    void reloadDistinguishesUnknownFromNotReloadable() throws Exception {
        HttpResponse<String> unknown = post("/api/v1/sessions/missing/reload", null);
        assertEquals(404, unknown.statusCode(), unknown.body());

        HttpResponse<String> demo = post("/api/v1/sessions/demo/reload", null);
        assertEquals(409, demo.statusCode(), "演示会话没有配置来源，要说清楚而不是笼统 500");
        assertTrue(demo.body().contains("not-reloadable"), demo.body());
    }

    @Test
    void sessionsRejectsPut() throws Exception {
        assertEquals(405, send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .method("PUT", HttpRequest.BodyPublishers.noBody()), null).statusCode());
    }

    @Test
    void catalogReturnsAbsoluteIdsWithSemantics() throws Exception {        HttpResponse<String> response = get("/api/v1/sessions/s1/catalog", null);

        assertEquals(200, response.statusCode());
        assertTrue(response.body().contains("\"ceid\":2001"), response.body());
        assertTrue(response.body().contains("\"slot\":\"START\""), response.body());
        assertTrue(response.body().contains("\"svid\":1001"), response.body());
        assertTrue(response.body().contains("\"unit\":\"C\""), response.body());

        assertEquals(404, get("/api/v1/sessions/missing/catalog", null).statusCode());
    }

    @Test
    void previewIsDirectlyReachable() throws Exception {
        assertEquals(200, get("/api/v1/preview?session=s1", null).statusCode());
    }

    @Test
    void previewAcceptsDefaultsWhenParamsOmitted() throws Exception {
        HttpResponse<String> response = get("/api/v1/preview?session=s1", null);

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"buckets\":120"), response.body());
        assertTrue(response.body().contains("\"from\":0"), response.body());
        assertTrue(response.body().contains("\"to\":60000"), response.body());
    }

    @Test
    void previewRejectsNonNumericParams() throws Exception {
        assertEquals(400, get("/api/v1/preview?session=s1&from=abc", null).statusCode());
        assertEquals(400, get("/api/v1/preview?session=s1&to=1.5", null).statusCode());
        assertEquals(400, get("/api/v1/preview?session=s1&buckets=x", null).statusCode());
    }

    @Test
    void previewRejectsInvertedRange() throws Exception {
        assertEquals(400, get("/api/v1/preview?session=s1&from=5000&to=5000", null).statusCode());
        assertEquals(400, get("/api/v1/preview?session=s1&from=9000&to=1000", null).statusCode());
    }

    @Test
    void previewRejectsOversizedWindow() throws Exception {
        /* 一天 86_400_000ms 是上限；再多就拒绝，而不是让 EventSimulator 空转。 */
        HttpResponse<String> ok = get(
                "/api/v1/preview?session=s1&from=0&to=86400000", null);
        assertEquals(200, ok.statusCode(), ok.body());

        HttpResponse<String> tooLarge = get(
                "/api/v1/preview?session=s1&from=0&to=86400001", null);
        assertEquals(400, tooLarge.statusCode(), tooLarge.body());
        assertTrue(tooLarge.body().contains("range-too-large"), tooLarge.body());

        /* to-from 溢出也要落在同一条分支（差值绕回负数） */
        HttpResponse<String> overflow = get(
                "/api/v1/preview?session=s1&from=-9223372036854775808&to=9223372036854775807", null);
        assertEquals(400, overflow.statusCode(), overflow.body());
        assertTrue(overflow.body().contains("bad-range") || overflow.body().contains("range-too-large"),
                overflow.body());

        /* 二进制预览走同一套参数校验 */
        assertEquals(400, getBytes("/api/v1/preview.bin?session=s1&to=86400001", null).statusCode());
    }

    @Test
    void configPreviewRejectsOversizedWindow() throws Exception {
        /* 草稿预览同样会跑 EventSimulator：超 24h 必须在参数层回 400，
           而不是让下层异常被吞成 422 config-invalid（把 CPU 预算问题报成配置错误） */
        HttpResponse<String> ok = post("/api/v1/config-preview?from=0&to=86400000", null);
        assertEquals(200, ok.statusCode(), ok.body());

        HttpResponse<String> tooLarge = post("/api/v1/config-preview?from=0&to=86400001", null);
        assertEquals(400, tooLarge.statusCode(), tooLarge.body());
        assertTrue(tooLarge.body().contains("range-too-large"), tooLarge.body());

        /* to-from 溢出同样落在拒绝分支 */
        HttpResponse<String> overflow = post(
                "/api/v1/config-preview?from=-9223372036854775808&to=9223372036854775807", null);
        assertEquals(400, overflow.statusCode(), overflow.body());
    }

    @Test
    void previewRejectsOutOfRangeBuckets() throws Exception {
        assertEquals(400, get("/api/v1/preview?session=s1&buckets=0", null).statusCode());
        assertEquals(400, get("/api/v1/preview?session=s1&buckets=501", null).statusCode());
        assertEquals(400, get("/api/v1/preview?session=s1&buckets=99999999999999", null).statusCode());
    }

    @Test
    void previewRequiresSessionAndChecksExistence() throws Exception {
        assertEquals(400, get("/api/v1/preview", null).statusCode());
        assertEquals(404, get("/api/v1/preview?session=missing", null).statusCode());
    }

    @Test
    void previewRejectsNonGet() throws Exception {
        assertEquals(405, post("/api/v1/preview?session=s1", null).statusCode());
    }

    @Test
    void binaryPreviewReturnsOctetStream() throws Exception {
        HttpResponse<byte[]> response = getBytes(
                "/api/v1/preview.bin?session=s1&from=0&to=1000&buckets=2", null);

        assertEquals(200, response.statusCode());
        assertTrue(response.headers().firstValue("Content-Type").orElse("").contains("application/octet-stream"),
                response.headers().toString());
        assertTrue(response.headers().firstValue("Content-Disposition").orElse("").contains("preview.bin"),
                response.headers().toString());
        assertEquals(List.of(1, 2, 3, 4), java.util.Arrays.stream(toInts(response.body())).boxed().toList());
        assertEquals(404, getBytes("/api/v1/preview.bin?session=missing", null).statusCode());
        assertEquals(405, post("/api/v1/preview.bin?session=s1", null).statusCode());
        assertEquals(400, getBytes("/api/v1/preview.bin?session=s1&buckets=0", null).statusCode());
    }

    @Test
    void messagesAreGetOnly() throws Exception {
        assertEquals(405, post("/api/v1/messages", null).statusCode());
        assertEquals(200, get("/api/v1/messages", null).statusCode());
    }

    @Test
    void messagesPassFiltersAndLimit() throws Exception {
        HttpResponse<String> response = get(
                "/api/v1/messages?limit=10&session=s1&direction=in", null);

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"limit\":10"), response.body());
        assertEquals(List.of("json:10:s1:in"), this.messageQueries);
    }

    @Test
    void messagesRejectBadParams() throws Exception {
        assertEquals(400, get("/api/v1/messages?limit=0", null).statusCode());
        assertEquals(400, get("/api/v1/messages?limit=5001", null).statusCode());
        assertEquals(400, get("/api/v1/messages?limit=x", null).statusCode());
        assertEquals(400, get("/api/v1/messages?direction=sideways", null).statusCode());
        assertEquals(400, get("/api/v1/messages?format=xml", null).statusCode());
        /* 设备与主机不能同时指定：一条记录只会属于其中一个对象 */
        assertEquals(400, get("/api/v1/messages?session=s1&host=h1", null).statusCode());
        assertEquals(400, get("/api/v1/messages?perspective=sideways", null).statusCode());
        assertEquals(400, get("/api/v1/messages?history=maybe", null).statusCode());
        assertEquals(400, get("/api/v1/messages?history=1", null).statusCode());
        assertEquals(400, get("/api/v1/messages?beforeSeq=x", null).statusCode());
    }

    @Test
    void messagesHistoryReadsObjectLogs() throws Exception {
        HttpResponse<String> byDevice = get(
                "/api/v1/messages?session=s1&history=1&limit=20&before=1700000000000&beforeSeq=42", null);
        assertEquals(200, byDevice.statusCode(), byDevice.body());
        assertTrue(byDevice.body().contains("\"source\":\"file\""), byDevice.body());

        HttpResponse<String> byHost = get("/api/v1/messages?host=h1&history=1&limit=5", null);
        assertEquals(200, byHost.statusCode(), byHost.body());

        HttpResponse<String> export = get(
                "/api/v1/messages?format=jsonl&host=h1&history=1&limit=5", null);
        assertEquals(200, export.statusCode(), export.body());

        assertEquals(List.of(
                "history::s1:1700000000000:42:20",
                "history:h1::0:0:5",
                "history-jsonl:h1::5"), this.messageQueries);
    }

    @Test
    void messagesFilterByHostAndPerspective() throws Exception {
        HttpResponse<String> byHost = get("/api/v1/messages?host=h1&limit=10", null);
        assertEquals(200, byHost.statusCode(), byHost.body());
        /* 内存环路径仍走旧的按会话/方向查询（假实现记录的是 legacy 参数） */
        assertEquals(List.of("json:10::"), this.messageQueries);
    }

    @Test
    void messagesJsonlDownloadsAsAttachment() throws Exception {
        HttpResponse<String> response = get(
                "/api/v1/messages?format=jsonl&limit=5&direction=in", null);

        assertEquals(200, response.statusCode(), response.body());
        assertTrue(response.headers().firstValue("Content-Type").orElse("").contains("application/x-ndjson"),
                response.headers().toString());
        assertTrue(response.headers().firstValue("Content-Disposition").orElse("").contains("messages.jsonl"),
                response.headers().toString());
        assertTrue(response.body().contains("\"sessionId\":\"s1\""), response.body());
        assertEquals(List.of("jsonl:5::in"), this.messageQueries);
    }

    @Test
    void messagesUnavailableIsServiceUnavailable() throws Exception {
        this.messagesAvailable = false;

        assertEquals(503, get("/api/v1/messages", null).statusCode());
        assertEquals(503, get("/api/v1/messages?format=jsonl", null).statusCode());
    }

    @Test
    void sendMessageRequiresPost() throws Exception {
        assertEquals(405, get("/api/v1/sessions/s1/message", null).statusCode());
        assertEquals(200, postSml("/api/v1/sessions/s1/message", null, "S1F1 W.").statusCode());
    }

    @Test
    void sendMessagePassesRawSmlAndMapsErrors() throws Exception {
        HttpResponse<String> ok = postSml("/api/v1/sessions/s1/message", null, "S1F1 W.");
        assertEquals(200, ok.statusCode(), ok.body());
        assertTrue(ok.body().contains("\"ok\":true"), ok.body());
        assertEquals(List.of("s1:S1F1 W."), this.sentSml);

        assertEquals(404, postSml("/api/v1/sessions/missing/message", null, "S1F1 W.").statusCode());
        assertEquals(409, postSml("/api/v1/sessions/closed/message", null, "S1F1 W.").statusCode());
        assertEquals(400, postSml("/api/v1/sessions/s1/message", null, "S1F1 BAD").statusCode());
    }

    @Test
    void sendMessageRejectsEmptyBody() throws Exception {
        assertEquals(400, postSml("/api/v1/sessions/s1/message", null, "   ").statusCode());
    }

    @Test
    void auditValidatesLimit() throws Exception {
        HttpResponse<String> response = get("/api/v1/audit?limit=10", null);
        assertEquals(200, response.statusCode(), response.body());
        assertTrue(response.body().contains("\"action\":\"trigger-ceid\""), response.body());
        assertTrue(response.body().contains("\"limit\":10"), response.body());
        assertEquals(405, post("/api/v1/audit", null).statusCode());
        assertEquals(400, get("/api/v1/audit?limit=0", null).statusCode());
        assertEquals(400, get("/api/v1/audit?limit=x", null).statusCode());
    }

    @Test
    void eventsListMapsUnknowns() throws Exception {
        HttpResponse<String> list = get("/api/v1/sessions/s1/events", null);
        assertEquals(200, list.statusCode(), list.body());
        assertTrue(list.body().contains("\"id\":\"beat\""), list.body());
        assertTrue(list.body().contains("\"triggerType\":\"periodic\""), list.body());
        assertEquals(404, get("/api/v1/sessions/missing/events", null).statusCode());
    }

    @Test
    void auditsMutatingOperationsWithActorAndRole() throws Exception {
        /* 手动触发已迁 v2：审计动作名仍是 trigger-ceid，目标换成设备语义 */
        assertEquals(202, post("/api/v2/devices/s1/runtime/ceid/2001", null).statusCode());
        assertTrue(this.auditEntries.stream().anyMatch(entry ->
                entry.contains("local:admin:trigger-ceid:s1:ceid=2001 outcome=OK")), this.auditEntries.toString());

        HttpResponse<String> created = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/sessions"))
                        .POST(HttpRequest.BodyPublishers.ofString("{\"config\":\"demo\"}", StandardCharsets.UTF_8)),
                null);
        assertEquals(201, created.statusCode(), created.body());
        assertTrue(this.auditEntries.stream().anyMatch(entry ->
                entry.contains("local:admin:session-create:demo:outcome=OK")), this.auditEntries.toString());
    }

    @Test
    void shutdownRequiresPost() throws Exception {
        assertEquals(405, get("/api/v1/shutdown", null).statusCode());
    }

    @Test
    void eventsRejectNonGet() throws Exception {
        assertEquals(405, post("/api/v1/events", null).statusCode());
    }


    @Test
    void ticketIsPostOnly() throws Exception {
        assertEquals(405, get("/api/v1/ticket", null).statusCode());
        assertEquals(200, post("/api/v1/ticket", null).statusCode());
    }

    @Test
    void sseTicketIsSingleUse() throws Exception {
        String ticket = postTicket();
        HttpClient client = HttpClient.newHttpClient();

        HttpResponse<InputStream> first = client.send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/events?ticket=" + ticket))
                        .timeout(Duration.ofSeconds(5)).GET().build(),
                HttpResponse.BodyHandlers.ofInputStream());
        assertEquals(200, first.statusCode(), "票据首次使用应建立连接");
        first.body().close();

        HttpResponse<String> second = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/events?ticket=" + ticket)).GET(), null);
        assertEquals(401, second.statusCode(), "同一票据不能用第二次");
    }

    @Test
    void sseRequiresValidTicket() throws Exception {
        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/events?ticket=deadbeef")).GET(), null);
        assertEquals(401, response.statusCode(), "没有有效票据时必须 401");
    }

    private String postTicket() throws Exception {
        HttpResponse<String> response = post("/api/v1/ticket", null);
        assertEquals(200, response.statusCode(), response.body());

        Matcher matcher = Pattern.compile("\"ticket\":\"([0-9a-f]+)\"").matcher(response.body());
        assertTrue(matcher.find(), response.body());
        return matcher.group(1);
    }

    /**
     * 跨域不再全放行：白名单外的来源既写不了，也读不到响应。
     *
     * <p>内网工具定位（ADR-0018）：不做鉴权，但来源要收窄。
     * {@code Access-Control-Allow-Origin: *} 意味着运营随手访问的任意网站
     * 都能把设备配置、报文与审计日志读走——读也是暴露面。</p>
     */
    @Test
    void corsOnlyEchoesTrustedOrigins() throws Exception {
        HttpResponse<String> preflight = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/health"))
                        .method("OPTIONS", HttpRequest.BodyPublishers.noBody())
                        .header("Origin", "https://evil.example"),
                null);
        assertEquals(204, preflight.statusCode(), "预检仍要回 204（只是不带放行头）");
        assertFalse(preflight.headers().firstValue("Access-Control-Allow-Origin").isPresent(),
                "白名单外的来源不能拿到放行头: " + preflight.headers().map());

        HttpResponse<String> get = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/health"))
                        .GET()
                        .header("Origin", "https://evil.example"),
                null);
        assertEquals(200, get.statusCode());
        assertFalse(get.headers().firstValue("Access-Control-Allow-Origin").isPresent(),
                "白名单外的来源读不到响应: " + get.headers().map());
    }

    /** 白名单里的来源（本机回环）要拿到回显的放行头，否则界面自己都调不通。 */
    @Test
    void corsEchoesTrustedLocalOrigin() throws Exception {
        HttpResponse<String> get = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/health"))
                        .GET()
                        .header("Origin", "http://localhost:" + this.server.port()),
                null);
        assertEquals(200, get.statusCode());
        assertEquals("http://localhost:" + this.server.port(),
                get.headers().firstValue("Access-Control-Allow-Origin").orElse(""));
    }

    /** 没有 Origin 的客户端（curl/脚本/桌面壳首跳）不受影响：它不是浏览器发起的跨站请求。 */
    @Test
    void corsWithoutOriginStaysOpen() throws Exception {
        HttpResponse<String> get = get("/api/v1/health", null);
        assertEquals("*", get.headers().firstValue("Access-Control-Allow-Origin").orElse(""),
                "非浏览器客户端不受来源限制");
    }

    /**
     * 跨站写请求必须被拒。
     *
     * <p>服务端不设凭据是内网工具的定位，但浏览器端是另一回事：用户打开任意
     * 恶意页面，它就能 POST 到 {@code http://localhost:PORT} 关停服务或改配置
     * （没有凭据可校验、预检也放行）。读仍然全放行，写按来源拒绝。</p>
     */
    @Test
    void crossSiteWriteIsRejected() throws Exception {
        HttpResponse<String> response = send(
                HttpRequest.newBuilder(URI.create(this.base + "/api/v1/shutdown"))
                        .POST(HttpRequest.BodyPublishers.noBody())
                        .header("Origin", "https://evil.example"),
                null);

        assertEquals(403, response.statusCode(), response.body());
        assertEquals(0, this.shutdownCalls, "跨站写请求不能被执行");
    }

    /** 没有 Origin 的客户端（curl/脚本/桌面壳首跳）不受影响：它不是浏览器发起的跨站请求。 */
    @Test
    void writeWithoutOriginStillWorks() throws Exception {
        HttpResponse<String> response = post("/api/v1/shutdown", null);

        assertEquals(200, response.statusCode(), response.body());
        assertEquals(1, this.shutdownCalls);
    }

    /** Host 头不再校验：内网工具，任何 Host 都照常响应（裸 socket 发包，HttpClient 不允许覆写 Host）。 */
    @Test
    void foreignHostIsAccepted() throws Exception {
        String response = rawGet("/api/v1/health", "evil.example");
        assertTrue(response.startsWith("HTTP/1.1 200"), response);

        String local = rawGet("/api/v1/health", "127.0.0.1:" + this.server.port());
        assertTrue(local.startsWith("HTTP/1.1 200"), local);
    }

    private String rawGet(String path, String host) throws Exception {
        try (Socket socket = new Socket("127.0.0.1", this.server.port())) {
            socket.setSoTimeout(5_000);
            OutputStream out = socket.getOutputStream();
            out.write(("GET " + path + " HTTP/1.1\r\n"
                    + "Host: " + host + "\r\n"
                    + "Connection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            out.flush();
            return new String(socket.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private HttpResponse<String> get(String path, String token) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path)).GET(), token);
    }

    private HttpResponse<String> postJson(String path, String token, String body) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path))
                .header("Content-Type", "application/json; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)), token);
    }

    private HttpResponse<String> post(String path, String token) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path))
                .POST(HttpRequest.BodyPublishers.noBody()), token);
    }

    private HttpResponse<byte[]> getBytes(String path, String token) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(this.base + path))
                .timeout(Duration.ofSeconds(10))
                .GET();
        if (token != null) {
            builder.header("Authorization", "Bearer " + token);
        }
        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(builder.build(), HttpResponse.BodyHandlers.ofByteArray());
    }

    private static int[] toInts(byte[] bytes) {
        int[] values = new int[bytes.length];
        for (int i = 0; i < bytes.length; i++) {
            values[i] = bytes[i] & 0xFF;
        }
        return values;
    }

    /**
     * 运行时编辑的 PUT/DELETE 子路径必须到达命令分发(默认 context 回 404),
     * 不能被方法门(405)或关会话分支(bad-path/400)吃掉——真后端冒烟抓到过一次回归。
     */
    @Test
    void runtimeEditPutAndDeleteSubpathsReachTheCommandDispatcher() throws Exception {
        String body = "{\"id\":\"p\",\"ceid\":1,\"trigger\":{\"type\":\"periodic\",\"periodMs\":1000}}";
        /* PUT 更新计划/变量值:到达 context(桩回 404)而不是 405 */
        assertEquals(404, putJson("/api/v2/devices/s1/runtime/plans/p", null, body).statusCode());
        assertEquals(404, putJson("/api/v2/devices/s1/runtime/svids/1001/pin", null, "{\"value\":1}").statusCode());
        /* DELETE 删除计划:到达 context 而不是被当关会话 */
        assertEquals(404, delete("/api/v2/devices/s1/runtime/plans/p", null).statusCode());
        /* DELETE 根路径仍是关会话(已有用例覆盖 404 未知会话) */
        assertEquals(404, delete("/api/v1/sessions/missing", null).statusCode());
    }

    private HttpResponse<String> putJson(String path, String token, String body) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path))
                .header("Content-Type", "application/json; charset=utf-8")
                .PUT(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)), token);
    }

    private HttpResponse<String> postSml(String path, String token, String sml) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path))
                .header("Content-Type", "text/plain; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(sml, StandardCharsets.UTF_8)), token);
    }

    private HttpResponse<String> delete(String path, String token) throws Exception {
        return send(HttpRequest.newBuilder(URI.create(this.base + path)).DELETE(), token);
    }

    private HttpResponse<String> send(HttpRequest.Builder builder, String token) throws Exception {
        if (token != null) {
            builder.header("Authorization", "Bearer " + token);
        }

        return HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()
                .send(builder.timeout(Duration.ofSeconds(10)).build(),
                        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }

    /**
     * 主机实例集合的路由不能被实例前缀抢走。
     *
     * <p>修复前：{@code /api/v1/host-sims/} 先注册，HttpServer 按注册顺序匹配，
     * 无尾斜杠的 {@code /api/v1/host-sims} 也落进实例处理器，
     * 切分得到空数组、取实例 id 时抛异常——连接被无解释地断开，
     * 前端看到的是"无法新建本机主机"。</p>
     */
    @Test
    void hostSimCollectionRouteIsNotShadowedByInstancePrefix() throws Exception {
        HttpResponse<String> list = get("/api/v1/host-sims", null);
        assertEquals(200, list.statusCode(), list.body());
        assertTrue(list.body().contains("hosts"), list.body());

        HttpResponse<String> created = postJson("/api/v1/host-sims", null, "{\"session\":\"s1\"}");
        assertEquals(201, created.statusCode(), created.body());
    }

    /**
     * 实例路径缺 id 时要回 400，不能崩。
     */
    @Test
    void hostSimInstancePathWithoutIdIsRejected() throws Exception {
        HttpResponse<String> response = get("/api/v1/host-sims/", null);
        assertTrue(response.statusCode() == 400 || response.statusCode() == 404,
                "空实例 id 应回 4xx，实际 " + response.statusCode() + "：" + response.body());
    }

    /**
     * 主机级压测路由：POST 受理回 202、GET 回状态、未知实例 404、参数错误 400。
     *
     * <p>与会话级 {@code /sessions/{id}/burst} 同一套状态码约定——前端按
     * {@code running}/{@code accepted} 轮询，不能靠 HTTP 200 判断"跑完了"。</p>
     */
    @Test
    void hostBurstAcceptsThenReportsStatus() throws Exception {
        HttpResponse<String> accepted = postJson("/api/v1/host-sims/host-1/burst", null,
                "{\"kind\":\"message\",\"sml\":\"S1F1 W.\",\"count\":3}");
        assertEquals(202, accepted.statusCode(), accepted.body());
        assertTrue(accepted.body().contains("\"accepted\":true"), accepted.body());

        HttpResponse<String> status = get("/api/v1/host-sims/host-1/burst", null);
        assertEquals(200, status.statusCode(), status.body());
        assertTrue(status.body().contains("\"running\":false"), status.body());

        HttpResponse<String> unknown = postJson("/api/v1/host-sims/missing/burst", null,
                "{\"kind\":\"message\",\"sml\":\"S1F1 W.\",\"count\":3}");
        assertEquals(404, unknown.statusCode(), unknown.body());

        HttpResponse<String> badCount = postJson("/api/v1/host-sims/host-1/burst", null,
                "{\"kind\":\"message\",\"sml\":\"S1F1 W.\",\"count\":0}");
        assertEquals(400, badCount.statusCode(), badCount.body());
    }

    /** 主机级压测只接受报文：CEID / 报警是设备侧能力，主机没有对应语义。 */
    @Test
    void hostBurstRejectsNonMessageKinds() throws Exception {
        HttpResponse<String> response = postJson("/api/v1/host-sims/host-1/burst", null,
                "{\"kind\":\"ceid\",\"ceid\":2001,\"count\":1}");
        assertEquals(400, response.statusCode(), response.body());
        assertTrue(response.body().contains("unsupported-kind"), response.body());
    }

}
