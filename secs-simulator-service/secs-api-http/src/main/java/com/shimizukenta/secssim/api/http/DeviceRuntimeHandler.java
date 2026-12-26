package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.util.Locale;
import java.util.Map;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.secssim.api.http.ApiContextSessionOps.DeviceBatchResult;
import com.shimizukenta.secssim.app.log.Log;
import com.sun.net.httpserver.HttpExchange;

/**
 * v2 设备域（{@code /api/v2/devices/} 前缀）的路由分派与运行时动作。
 *
 * <p>计划、目录编辑、执行台账与链路各自有独立处理器；本类只负责把路径第二段
 * 分派过去，并处理手动消息、报警与 CEID 触发。</p>
 */
final class DeviceRuntimeHandler extends HttpSupport {

    private static final Log.Facade LOG = Log.of(DeviceRuntimeHandler.class);

    private final PlanExecutionsHandler plans;
    private final CatalogEditHandler catalogs;
    private final DeviceLinkHandler links;

    DeviceRuntimeHandler(ApiContext context, AccessControl access, AuditSink audit) {
        super(context, access, audit);
        this.plans = new PlanExecutionsHandler(context, access, audit);
        this.catalogs = new CatalogEditHandler(context, access, audit);
        this.links = new DeviceLinkHandler(context, access, audit);
    }


    /**
     * v2 设备域总入口（{@code /api/v2/devices/} 前缀）。
     *
     * <p>版本历史与运行态台账共用一个 HttpServer 上下文，按路径第二段分派：
     * {@code config/**} 走原有版本历史，{@code runtime/**} 走 M4 的执行台账、
     * 单步试跑与启用态。注册两个同前缀的上下文会被 HttpServer 按注册顺序吞掉，
     * 所以分发只能放在同一个 handler 里。</p>
     */
    void handleDeviceV2(HttpExchange ex) throws IOException {
        String path = ex.getRequestURI().getPath();
        if (!path.startsWith(ApiPaths.DEVICE_V2_PREFIX)) {
            respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }
        String rest = path.substring(ApiPaths.DEVICE_V2_PREFIX.length());
        String[] parts = rest.split("/");
        if (parts.length >= 2 && "link".equals(parts[1]) && !parts[0].isBlank()) {
            if (parts.length == 2) {
                this.links.handleDeviceLinkStateV2(ex, parts[0]);
                return;
            }
            if (parts.length == 3) {
                this.links.handleDeviceLinkV2(ex, parts[0], parts[2]);
                return;
            }
            respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }
        if (parts.length >= 2 && "cycle".equals(parts[1]) && !parts[0].isBlank()) {
            /* 工艺周期（2026-11-16 设计 §2.4）：/api/v2/devices/{id}/cycle[/{start|stop}]，
               与契约同形——不在 runtime 段下 */
            this.handleDeviceCycleV2(ex, parts[0], ex.getRequestMethod().toUpperCase(Locale.ROOT), parts);
            return;
        }
        if (parts.length == 2 && "apply-sections".equals(parts[1]) && !parts[0].isBlank()) {
            this.handleApplySectionsV2(ex, parts[0]);
            return;
        }
        if (parts.length >= 3 && !parts[0].isBlank() && "runtime".equals(parts[1])) {
            this.handleDeviceRuntimeV2(ex, parts);
            return;
        }
        if (parts.length == 1 && "batch".equals(parts[0])
                && "POST".equalsIgnoreCase(ex.getRequestMethod())) {
            this.handleDeviceBatchV2(ex);
            return;
        }
        if (parts.length == 1 && "demo".equals(parts[0])
                && "POST".equalsIgnoreCase(ex.getRequestMethod())) {
            this.handleDemoDevicesV2(ex);
            return;
        }
        if (parts.length == 1 && "editing".equals(parts[0])) {
            this.handleEditingListV2(ex);
            return;
        }
        if (parts.length == 2 && "editing".equals(parts[1]) && !parts[0].isBlank()) {
            this.handleEditingClaimV2(ex, parts[0]);
            return;
        }
        if (parts.length == 1 && !parts[0].isBlank()
                && "DELETE".equalsIgnoreCase(ex.getRequestMethod())) {
            /* DELETE /api/v2/devices/{id}：销毁会话（释放端口、清运行态）。
               只断链走 /link/disconnect；删除设备实体走 DELETE /api/v1/configs/{name}。 */
            this.handleDeviceDestroyV2(ex, parts[0]);
            return;
        }
        this.links.handleConfigRevisionsV2(ex);
    }

    /**
     * DELETE /api/v2/devices/{id}：销毁会话。
     *
     * <p>端口释放、会话从注册表移除、运行态编辑清理；设备实体与配置正文保留，
     * 之后再「启动设备」会按配置重建一个新的会话。</p>
     *
     * @param ex       交换
     * @param deviceId 设备 id（或配置名 stem）
     * @throws IOException 写响应失败
     */
    private void handleDeviceDestroyV2(HttpExchange ex, String deviceId) throws IOException {
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        SessionOutcome outcome = this.context.destroyDeviceV2(deviceId);
        audit(ex, "device-destroy", deviceId, "outcome=" + outcome);
        switch (outcome) {
            case OK -> respond(ex, 200, "{\"ok\":true,\"destroyed\":true}");
            case UNKNOWN_SESSION -> respond(ex, 404, "{\"ok\":false,\"error\":\"device-not-running\"}");
            default -> respond(ex, 502, "{\"ok\":false,\"error\":\"destroy-failed\"}");
        }
    }

    /**
     * v2:设备配置版本历史(GET /api/v2/devices/{name}/config/revisions)。
     */
    void handleConfigRevisionsV2(HttpExchange ex) throws IOException {
        this.links.handleConfigRevisionsV2(ex);
    }

    /** 批量动作名：与前端工作台的批量按钮一一对应。 */
    private static final java.util.Set<String> BATCH_ACTIONS =
            java.util.Set.of("start", "stop", "reload", "delete", "sync-config");

    /** 一次批量请求最多作用多少台：全选也就几十台，500 足够且能挡住脚本刷接口。 */
    private static final int MAX_BATCH_DEVICES = 500;

    /** 批量请求体上限（只含标识与几个标量）。 */
    private static final int MAX_BATCH_BYTES = 256 * 1024;

    /**
     * POST /api/v2/devices/batch：工作台批量动作。
     *
     * <p>以前前端逐台发请求：批量重启十台就是十条 HTTP，中途失败只剩零散日志，
     * 审计里也拼不出"这一批到底成了几台"。这里一次请求、顺序执行、单项失败
     * 不中断，逐项返回状态与原因，最后按成功/失败条数落一条审计。</p>
     */
    private void handleDeviceBatchV2(HttpExchange ex) throws IOException {
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        JsonHub root = readJsonObject(ex, MAX_BATCH_BYTES);
        if (root == null) {
            return;
        }
        String action = root.get("action") == null
                ? "" : root.get("action").optionalString().orElse("").trim();
        if (!BATCH_ACTIONS.contains(action)) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-action\"}");
            return;
        }
        JsonHub rawDevices = root.get("devices");
        if (rawDevices == null || !rawDevices.isArray()
                || rawDevices.length() == 0 || rawDevices.length() > MAX_BATCH_DEVICES) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-devices\"}");
            return;
        }
        java.util.LinkedHashSet<String> devices = new java.util.LinkedHashSet<>();
        for (int i = 0; i < rawDevices.length(); i++) {
            String id = rawDevices.get(i).optionalString().orElse("").trim();
            if (!id.isEmpty()) {
                devices.add(id);
            }
        }
        if (devices.isEmpty()) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-devices\"}");
            return;
        }
        String source = root.get("source") == null
                ? "" : root.get("source").optionalString().orElse("").trim();
        int portBase = optionalInt(root, "portBase", 5100);
        int deviceIdBase = optionalInt(root, "deviceIdBase", 0);
        if ("sync-config".equals(action)) {
            if (source.isEmpty()) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"missing-source\"}");
                return;
            }
            if (portBase < 1 || portBase > 65_535) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-port-base\"}");
                return;
            }
            if (deviceIdBase < 0 || deviceIdBase > 32_767) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-device-id-base\"}");
                return;
            }
        }
        DeviceBatchResult result = this.context.batchDevicesV2(action,
                java.util.List.copyOf(devices), source, portBase, deviceIdBase);
        if (result == null) {
            respond(ex, 405, "{\"ok\":false,\"error\":\"batch-not-supported\"}");
            return;
        }
        audit(ex, "device-batch", action,
                "count=" + devices.size() + " succeeded=" + result.succeeded()
                        + " failed=" + result.failed());
        respond(ex, 200, result.json());
    }

    /** 可选整数字段：缺失/类型不对用兜底值，越界由调用方校验。 */
    private static int optionalInt(JsonHub root, String key, int fallback) {
        JsonHub value = root.get(key);
        return value == null ? fallback : value.optionalInt().orElse(fallback);
    }

    /**
     * GET /api/v2/devices/editing：谁正在编辑哪些设备（协作提示）。
     *
     * <p>清单用它给"别人正在改"的设备打标记。它不是锁，不拦保存（ADR-0023）。</p>
     */
    private void handleEditingListV2(HttpExchange ex) throws IOException {
        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "GET");
            return;
        }
        respond(ex, 200, this.context.editingListJson());
    }

    /**
     * POST /api/v2/devices/{id}/editing：声明我在编辑这台设备（心跳续期）。
     * DELETE 同路径：撤销声明（离开配置页时调用，重复调用无害）。
     *
     * <p>操作者取请求里声明的名字（{@code X-Secs-Actor} 头），没声明记 {@code local}。
     * 不落审计：声明本身不改任何状态，审计留给真正改东西的动作。</p>
     */
    private void handleEditingClaimV2(HttpExchange ex, String device) throws IOException {
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        String method = ex.getRequestMethod().toUpperCase(Locale.ROOT);
        AccessControl.Principal principal = authenticate(ex);
        String actor = principal == null ? "local" : principal.name();
        if ("POST".equals(method)) {
            respond(ex, 200, this.context.editingClaimJson(device, actor));
            return;
        }
        if ("DELETE".equals(method)) {
            this.context.editingRelease(device, actor);
            respond(ex, 200, "{\"ok\":true}");
            return;
        }
        respondMethodNotAllowed(ex, "POST, DELETE");
    }

    /**
     * POST /api/v2/devices/demo：创建演示设备。
     *
     * <p>体可为空（全部类型各建一台）或 {@code {"kind":"etch"}}（只建一种）。
     * 名字与端口由后端挑没被占用的，设备只入库不启动——
     * 演示设备是给第一次打开界面的人看的，不该让人先查端口再起名字。</p>
     */
    private void handleDemoDevicesV2(HttpExchange ex) throws IOException {
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        String body = readBody(ex, MAX_BODY_BYTES);
        String kind = "";
        if (!body.isBlank()) {
            JsonHub root;
            try {
                root = JsonHub.fromJson(body);
            } catch (RuntimeException e) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
                return;
            }
            if (root == null || !root.isObject()) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
                return;
            }
            kind = str(root, "kind").trim();
        }
        DemoDevice.Result result = this.context.createDemoDevices(kind);
        audit(ex, "device-demo-create", kind.isEmpty() ? "all" : kind,
                "created=" + result.created().size() + " failed=" + result.failed().size());
        if (result.created().isEmpty()) {
            /* 未知类型是调用方传错了（400）；其余「一台都没建成」是建不出来（422） */
            boolean unknownKind = result.failed().stream()
                    .anyMatch(item -> "unknown-kind".equals(item.error()));
            respond(ex, unknownKind ? 400 : 422, demoJson(result));
            return;
        }
        respond(ex, 201, demoJson(result));
    }

    /** 创建演示设备的结果 JSON。 */
    private static String demoJson(DemoDevice.Result result) {
        StringBuilder sb = new StringBuilder(128);
        sb.append("{\"ok\":true,\"created\":[");
        for (int i = 0; i < result.created().size(); i++) {
            DemoDevice.Created item = result.created().get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append("{\"name\":\"").append(json(item.name()))
                    .append("\",\"deviceName\":\"").append(json(item.deviceName()))
                    .append("\",\"port\":").append(item.port())
                    .append(",\"deviceId\":").append(item.deviceId())
                    .append(",\"kind\":\"").append(json(item.kind()))
                    .append("\",\"label\":\"").append(json(item.label()))
                    .append("\"}");
        }
        sb.append("],\"failed\":[");
        for (int i = 0; i < result.failed().size(); i++) {
            DemoDevice.Failed item = result.failed().get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append("{\"kind\":\"").append(json(item.kind()))
                    .append("\",\"error\":\"").append(json(item.error()))
                    .append("\",\"message\":\"").append(json(item.message()))
                    .append("\"}");
        }
        return sb.append("]}").toString();
    }

    /**
     * v2 设备运行时：{@code /api/v2/devices/{id}/runtime/**}（设计 §2.5）。
     *
     * <p>读写分权：GET 只要求 VIEWER，任何改动都要 OPERATOR。这里的所有增删改都
     * 只落运行态（{@code runtime_plan_override} / {@code runtime_catalog_edit} /
     * {@code runtime_svid_pin}），不回写配置——配置仍是「设备真实长什么样」的唯一来源，
     * 运行态覆盖只在重载/重启时按顺序重放。</p>
     *
     * @param ex    交换
     * @param parts 路径段（已去掉前缀：{@code [deviceId, "runtime", 资源, ...]}）
     * @throws IOException 写响应失败
     */
    private void handleDeviceRuntimeV2(HttpExchange ex, String[] parts) throws IOException {
        try {
            this.dispatchDeviceRuntimeV2(ex, parts);
        } catch (com.shimizukenta.jsonhub.JsonHubParseException
                | com.shimizukenta.jsonhub.JsonHubUnsupportedOperationException
                | com.shimizukenta.jsonhub.JsonHubBuildException
                | com.shimizukenta.jsonhub.JsonHubIndexOutOfBoundsException e) {
            /* 请求体不是合法 JSON、或缺字段/类型不对（`root.get("ceid").longValue()`
               在缺键时 NPE、在字符串值时抛 UnsupportedOperation）：这是调用方的错。
               v1 的编辑路径早就这么兜了，v2 之前漏了——一个截断的 body 就能打出 500。
               解析器的内部消息只进日志，响应里给稳定错误码。 */
            LOG.error("设备运行时请求体不是合法 JSON", e);
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
        } catch (IllegalArgumentException e) {
            LOG.error("设备运行时请求参数不合法", e);
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-request\"}");
        }
    }

    /** 运行时资源的实际分派（异常由 {@link #handleDeviceRuntimeV2} 统一收敛成 4xx）。 */
    private void dispatchDeviceRuntimeV2(HttpExchange ex, String[] parts) throws IOException {
        String deviceId = parts[0];
        String method = ex.getRequestMethod().toUpperCase(Locale.ROOT);
        String resource = parts.length > 2 ? parts[2] : "";

        switch (resource) {
            case "executions" -> {
                if (parts.length != 3) {
                    respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
                    return;
                }
                this.plans.handleExecutionsV2(ex, deviceId);
            }
            case "plans" -> this.plans.handlePlansV2(ex, deviceId, method, parts);
            case "cycle" -> this.handleDeviceCycleV2(ex, deviceId, method, parts);
            case "catalog" -> this.catalogs.handleCatalogEditV2(ex, deviceId, method, parts);
            case "svids" -> this.catalogs.handleSvidPinV2(ex, deviceId, method, parts);
            case "message" -> this.handleDeviceMessageV2(ex, deviceId, method);
            case "alarm" -> this.handleDeviceAlarmV2(ex, deviceId, method, parts);
            case "alarms" -> this.handleDeviceAlarmsV2(ex, deviceId, method);
            case "ceid" -> this.handleDeviceCeidV2(ex, deviceId, method, parts);
            default -> respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
        }
    }

    /**
     * POST /api/v2/devices/{id}/apply-sections：把刚落盘的配置段应用到这台设备。
     *
     * <p>请求体 {@code {"sections":["plans","throttle"]}}，段名与分段保存的
     * {@code changed} 一一对应。服务端以磁盘内容为准重新编译，再按段最小应用；
     * 前端不需要传新的配置正文，避免"UI 里的草稿"与"实际生效"出现两份真相。</p>
     */
    private void handleApplySectionsV2(HttpExchange ex, String deviceId) throws IOException {
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        String body = readBody(ex, MAX_CONFIG_BYTES);
        java.util.List<String> sections = new java.util.ArrayList<>();
        try {
            com.shimizukenta.jsonhub.JsonHub root = com.shimizukenta.jsonhub.JsonHub.fromJson(body);
            com.shimizukenta.jsonhub.JsonHub list = root.isObject() ? root.get("sections") : null;
            if (list == null || !list.isArray()) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
                return;
            }
            for (int i = 0; i < list.length(); i += 1) {
                com.shimizukenta.jsonhub.JsonHub item = list.get(i);
                if (item != null && item.isString()) {
                    item.optionalString().ifPresent(sections::add);
                }
            }
        } catch (RuntimeException e) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
            return;
        }
        ApiContextSessionOps.SectionsApplyResult result = this.context.applySectionsV2(deviceId, sections);
        audit(ex, "apply-sections", deviceId, "status=" + result.status());
        respond(ex, result.status(), result.json());
    }

    /**
     * v2 工艺周期（2026-11-16 设计 §2.4/M3）——注意路径在 {@code /api/v2/devices/{id}/cycle}
     * （无 runtime 段，与契约同形）；{@code GET} 运行态、{@code POST /cycle/start|stop} 启停。
     *
     * <p>启动有 ONLINE 门控（409 {@code not-online}，同计划启停）；
     * 配置里没有 cycle 段时启动回 409 {@code no-cycle}。</p>
     */
    private void handleDeviceCycleV2(HttpExchange ex, String deviceId, String method, String[] parts)
            throws IOException {
        if (parts.length == 2) {
            if (!"GET".equals(method)) {
                respondMethodNotAllowed(ex, "GET");
                return;
            }
            if (!requireRole(ex, ApiRole.VIEWER)) {
                return;
            }
            String json = this.context.cycleJsonV2(deviceId);
            if (json == null) {
                respond(ex, 404, "{\"ok\":false,\"error\":\"device-not-found\"}");
                return;
            }
            respond(ex, 200, json);
            return;
        }
        String action = parts.length > 2 ? parts[2] : "";
        if (!"start".equals(action) && !"stop".equals(action)) {
            respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }
        if (!"POST".equals(method)) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        SessionOutcome outcome = "start".equals(action)
                ? this.context.cycleStartV2(deviceId)
                : this.context.cycleStopV2(deviceId);
        audit(ex, "cycle-" + action, deviceId, "outcome=" + outcome);
        switch (outcome) {
            case OK -> respond(ex, 200, "{\"ok\":true,\"state\":\""
                    + ("start".equals(action) ? "RUNNING" : "STOPPED") + "\"}");
            case UNKNOWN_SESSION -> respond(ex, 404, "{\"ok\":false,\"error\":\"device-not-found\"}");
            case NOT_ONLINE -> respond(ex, 409, "{\"ok\":false,\"error\":\"not-online\"}");
            default -> respond(ex, 409, "{\"ok\":false,\"error\":\"no-cycle\"}");
        }
    }

    /** {@code POST /runtime/message}：手动 SML 原文，不套 JSON 外壳。 */
    private void handleDeviceMessageV2(HttpExchange ex, String deviceId, String method)
            throws IOException {
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        if (!"POST".equals(method)) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        String sml = readBody(ex, MAX_SML_BYTES);
        if (sml.isBlank()) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"empty-sml\"}");
            return;
        }
        try {
            String result = this.context.sendSmlV2(deviceId, sml);
            if (result == null) {
                audit(ex, "send-sml", deviceId, "outcome=unknown-device bytes=" + sml.length());
                respond(ex, 404, "{\"ok\":false,\"error\":\"device-not-found\"}");
                return;
            }
            audit(ex, "send-sml", deviceId, "outcome=ok bytes=" + sml.length());
            respond(ex, 200, result);
        } catch (IllegalArgumentException e) {
            audit(ex, "send-sml", deviceId, "outcome=bad-sml bytes=" + sml.length());
            /* 解析器内部消息只进日志：响应里给稳定错误码 */
            LOG.error("手动发送 SML 解析失败（v2 设备 " + deviceId + "）", e);
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-sml\"}");
        } catch (IllegalStateException e) {
            audit(ex, "send-sml", deviceId, "outcome=not-open bytes=" + sml.length());
            respond(ex, 409, "{\"ok\":false,\"error\":\"device-offline\"}");
        } catch (IOException e) {
            audit(ex, "send-sml", deviceId, "outcome=failed bytes=" + sml.length());
            LOG.error("手动发送 SML 失败（v2 设备 {}，SML: {}）", deviceId, head(sml), e);
            respond(ex, 502, "{\"ok\":false,\"error\":\"send-failed\"}");
        }
    }

    /** 日志里只放 SML 首行：整段 SML 可能有几十行，进了日志就没人看得懂。 */
    private static String head(String sml) {
        if (sml == null) {
            return "";
        }
        int newline = sml.indexOf('\n');
        String first = (newline >= 0 ? sml.substring(0, newline) : sml).strip();
        return first.length() <= 120 ? first : first.substring(0, 120) + "…";
    }

    /** {@code POST|DELETE /runtime/alarm/{alid}}：置位 / 清除。 */
    private void handleDeviceAlarmV2(HttpExchange ex, String deviceId, String method,
                                     String[] parts) throws IOException {
        if (parts.length != 4) {
            respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        boolean set;
        if ("POST".equals(method)) {
            set = true;
        } else if ("DELETE".equals(method)) {
            set = false;
        } else {
            respondMethodNotAllowed(ex, "POST, DELETE");
            return;
        }
        Integer alid = ConfigHandler.intOrNull(parts[3]);
        if (alid == null || alid < 1) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-alid\"}");
            return;
        }

        /* 文本与类别既可以放 JSON body，也可以放 query：v1 用的是 query，
           这里两种都认，免得调用方为一元值再包一层 JSON */
        Map<String, String> query = parseQuery(ex.getRequestURI().getRawQuery());
        String text = query.getOrDefault("text", "");
        String categoryRaw = query.getOrDefault("category", "1");
        String body = readBody(ex);
        if (!body.isBlank()) {
            try {
                JsonHub root = JsonHub.fromJson(body);
                if (!root.isObject()) {
                    throw new IllegalArgumentException("expected object");
                }
                if (root.containsKey("text")) {
                    text = root.get("text").optionalString().orElse(text);
                }
                if (root.containsKey("category")) {
                    /* 只认数字：字符串形式的类别交给 query 传，省掉一层隐式转换 */
                    categoryRaw = String.valueOf(root.get("category").optionalInt()
                            .orElseThrow(() -> new IllegalArgumentException("category")));
                }
            } catch (RuntimeException e) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
                return;
            }
        }

        Integer category = ConfigHandler.intOrNull(categoryRaw);
        if (category == null || category < 1 || category > 7) {
            /* ALCD 低 3 位是类别，0 无定义：入口就拒，别等 AlarmReporter 抛 IOException 变 500 */
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-category\"}");
            return;
        }
        if (!isAscii(text)) {
            /* SECS-II 的 A 是 US-ASCII（ALTX 含中文编码会失败） */
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-text\"}");
            return;
        }

        TriggerOutcome outcome = this.context.triggerAlarmV2(deviceId, alid, set, text, category);
        audit(ex, "alarm", deviceId, "alid=" + alid + " set=" + set
                + " category=" + category + " outcome=" + outcome);
        respondTrigger(ex, outcome);
    }

    /**
     * {@code GET /runtime/alarms}：设备当前的活动报警快照。
     *
     * <p>与 {@code POST|DELETE /runtime/alarm/{alid}} 的分工：alarm 是「发一条
     * S5F1」的动作，alarms 是读会话内置位状态的查询。只读不记审计：
     * 界面切一次设备就拉一次快照，记下来只会淹没真正的操作。</p>
     */
    private void handleDeviceAlarmsV2(HttpExchange ex, String deviceId, String method)
            throws IOException {
        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }
        if (!"GET".equals(method)) {
            respondMethodNotAllowed(ex, "GET");
            return;
        }
        String json = this.context.alarmsJsonV2(deviceId);
        if (json == null) {
            respond(ex, 404, "{\"ok\":false,\"error\":\"device-not-found\"}");
            return;
        }
        respond(ex, 200, json);
    }

    /** {@code POST /runtime/ceid/{ceid}}：手动触发一次采集事件上报。 */
    private void handleDeviceCeidV2(HttpExchange ex, String deviceId, String method,
                                    String[] parts) throws IOException {
        if (parts.length != 4) {
            respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        if (!"POST".equals(method)) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        Integer ceid = ConfigHandler.intOrNull(parts[3]);
        if (ceid == null || ceid < 1) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-ceid\"}");
            return;
        }
        TriggerOutcome outcome = this.context.triggerCeidV2(deviceId, ceid);
        audit(ex, "trigger-ceid", deviceId, "ceid=" + ceid + " outcome=" + outcome);
        respondTrigger(ex, outcome);
    }

    /** 触发类结果的状态码映射（与 v1 手动触发保持一致：202 受理、409 未在线）。 */
    private static void respondTrigger(HttpExchange ex, TriggerOutcome outcome) throws IOException {
        switch (outcome) {
            case OK -> respond(ex, 202, "{\"ok\":true}");
            case UNKNOWN_SESSION -> respond(ex, 404, "{\"ok\":false,\"error\":\"device-not-found\"}");
            case NOT_OPEN -> respond(ex, 409, "{\"ok\":false,\"error\":\"device-offline\"}");
            /* 发送失败是链路/对端的问题，不是本进程的 bug：与 v2 手动发送、
               主机模拟发送统一用 502，客户端据此提示"重试/检查链路"而不是"报 bug" */
            case FAILED -> respond(ex, 502, "{\"ok\":false,\"error\":\"send-failed\"}");
        }
    }

    /** SECS-II 的 A 类型只允许 US-ASCII。 */
    private static boolean isAscii(String text) {
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) > 0x7F) {
                return false;
            }
        }
        return true;
    }
}
