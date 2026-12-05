package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.util.List;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;
import com.shimizukenta.jsonhub.JsonObjectPair;
import com.shimizukenta.jsonhub.JsonString;
import com.sun.net.httpserver.HttpExchange;

/**
 * 配置域：配置目录、配置本体的读写、校验与保存、内置模板目录、草稿曲线预览。
 */
final class ConfigHandler extends HttpSupport {

    /** 未分组的设备与主机都落在这一组（与界面约定一致）。 */
    private static final String DEFAULT_REGION = "Default";

    /** 没保存过区域分组时的空分组。 */
    private static final String DEFAULT_REGIONS_JSON =
            "{\"names\":[\"" + DEFAULT_REGION + "\"],\"devices\":{},\"hosts\":{}}";

    /** 区域分组正文上限：一台设备的映射几十字节，64 KiB 够容纳几千条。 */
    private static final int MAX_REGION_BYTES = 64 * 1024;

    /** 分组名上限（与界面一致：32 个字符）。 */
    private static final int REGION_NAME_MAX = 32;

    /** 设备配置名 / 主机 id 的键长上限。 */
    private static final int REGION_KEY_MAX = 200;

    /** 分组名数量上限。 */
    private static final int REGION_NAMES_MAX = 200;

    /** 设备 + 主机归属条目各自的上限。 */
    private static final int REGION_ENTRIES_MAX = 2_000;

    /** 模板域：内置设备模板目录、自定义模板与参数模板。 */
    private final ConfigTemplateHandler templates;

    /** v2 设备域：运行时动作、计划、目录编辑、执行台账与链路。 */
    private final DeviceRuntimeHandler deviceRuntime;

    ConfigHandler(ApiContext context, AccessControl access, AuditSink audit) {
        super(context, access, audit);
        this.templates = new ConfigTemplateHandler(context, access, audit);
        this.deviceRuntime = new DeviceRuntimeHandler(context, access, audit);
    }

    /**
     * GET/PUT /api/v1/ui/regions：设备与主机的区域分组。
     *
     * <p>分组是"界面怎么组织设备"，此前只存在浏览器 localStorage：换一台机器
     * 打开界面就全变成默认分组，多人共用一套后端时也各看各的。现在落 config.db，
     * 与设备/主机配置同库备份。GET 没保存过时给默认空分组；PUT 覆盖保存，
     * 入库前统一清洗（去空白、分组名截到 32 字、超量截断），坏数据不会带进库。</p>
     */
    void handleUiRegions(HttpExchange ex) throws IOException {
        if (!requireExactPath(ex, ApiPaths.UI_REGIONS)) {
            return;
        }
        if ("GET".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.VIEWER)) {
                return;
            }
            String json = this.context.regionsJson();
            respond(ex, 200, json == null || json.isBlank() ? DEFAULT_REGIONS_JSON : json);
            return;
        }
        if ("PUT".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.OPERATOR)) {
                return;
            }
            JsonHub root = readJsonObject(ex, MAX_REGION_BYTES);
            if (root == null) {
                return;
            }
            Regions regions;
            try {
                regions = normalizeRegions(root);
            } catch (RuntimeException e) {
                /* 形状对但值不是预期类型（比如 names 里塞对象）：按下述规则丢弃即可，
                   真到这一步说明 JSON 结构本身不合法 */
                regions = null;
            }
            if (regions == null) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-regions\"}");
                return;
            }
            if (!this.context.saveRegions(regions.json())) {
                respond(ex, 500, "{\"ok\":false,\"error\":\"save-failed\"}");
                return;
            }
            audit(ex, "regions-save", "ui",
                    "names=" + regions.names() + " devices=" + regions.devices()
                            + " hosts=" + regions.hosts());
            respond(ex, 200, "{\"ok\":true}");
            return;
        }
        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }
        respondMethodNotAllowed(ex, "GET, PUT");
    }

    /** 规范化后的区域分组：JSON + 计数（审计用）。 */
    private record Regions(String json, int names, int devices, int hosts) {
    }

    /**
     * 清洗区域分组请求体；结构不合法（names 不是数组、devices/hosts 不是对象）返回 {@code null}。
     *
     * <p>单个条目坏了不拒绝整份：非字符串分组名、超长键一律丢弃，
     * 与旧版界面读到坏 localStorage 时的处理保持一致——界面不能因为一条脏数据整页崩掉。</p>
     */
    private static Regions normalizeRegions(JsonHub root) {
        java.util.LinkedHashSet<String> names = new java.util.LinkedHashSet<>();
        names.add(DEFAULT_REGION);
        JsonHub rawNames = root.get("names");
        if (rawNames != null && !rawNames.isNull()) {
            if (!rawNames.isArray()) {
                return null;
            }
            for (int i = 0; i < rawNames.length() && names.size() < REGION_NAMES_MAX; i++) {
                String name = cleanRegion(rawNames.get(i));
                if (!name.isEmpty()) {
                    names.add(name);
                }
            }
        }
        java.util.Map<String, String> devices = cleanAssignments(root.get("devices"));
        java.util.Map<String, String> hosts = cleanAssignments(root.get("hosts"));
        if (devices == null || hosts == null) {
            return null;
        }
        /* 只存了归属、目录里没有的分组也补进 names：界面的分组下拉要能看到它 */
        for (String region : concat(devices.values(), hosts.values())) {
            if (names.size() >= REGION_NAMES_MAX) {
                break;
            }
            names.add(region);
        }

        JsonHubBuilder b = JsonHub.getBuilder();
        List<JsonHub> nameNodes = new java.util.ArrayList<>(names.size());
        for (String name : names) {
            nameNodes.add(b.string(name));
        }
        return new Regions(b.object(
                b.pair("names", b.array(nameNodes)),
                b.pair("devices", b.object(pairsOf(devices, b))),
                b.pair("hosts", b.object(pairsOf(hosts, b)))).toJson(),
                names.size(), devices.size(), hosts.size());
    }

    /** 一个分组名：非字符串当空串，去空白后截到 {@link #REGION_NAME_MAX}。 */
    private static String cleanRegion(JsonHub node) {
        if (node == null || node.isNull()) {
            return "";
        }
        String value = node.optionalString().orElse("").trim();
        return value.length() > REGION_NAME_MAX ? value.substring(0, REGION_NAME_MAX) : value;
    }

    /**
     * 一组"标识 → 分组"的映射；结构不是对象返回 {@code null}。
     *
     * <p>非字符串的分组值、空键、超长键直接丢弃：这些只可能来自手改文件或别的脚本，
     * 保留下来只会在界面上渲染成空白。</p>
     */
    private static java.util.Map<String, String> cleanAssignments(JsonHub raw) {
        if (raw == null || raw.isNull()) {
            return new java.util.LinkedHashMap<>();
        }
        if (!raw.isObject()) {
            return null;
        }
        java.util.Map<String, String> result = new java.util.LinkedHashMap<>();
        for (JsonString key : raw.keySet()) {
            if (result.size() >= REGION_ENTRIES_MAX) {
                break;
            }
            String name = key.unescaped();
            if (name.isEmpty() || name.length() > REGION_KEY_MAX) {
                continue;
            }
            String region = cleanRegion(raw.get(name));
            if (!region.isEmpty()) {
                result.put(name, region);
            }
        }
        return result;
    }

    /** 拼两组映射的值为一个可迭代序列（补 names 用）。 */
    private static Iterable<String> concat(java.util.Collection<String> first,
                                           java.util.Collection<String> second) {
        List<String> merged = new java.util.ArrayList<>(first);
        merged.addAll(second);
        return merged;
    }

    /** 映射 → JSON 对象键值对。 */
    private static List<JsonObjectPair> pairsOf(java.util.Map<String, String> assignments, JsonHubBuilder b) {
        List<JsonObjectPair> pairs = new java.util.ArrayList<>(assignments.size());
        for (java.util.Map.Entry<String, String> entry : assignments.entrySet()) {
            pairs.add(b.pair(entry.getKey(), entry.getValue()));
        }
        return pairs;
    }


    /**
     * POST /api/v1/config-preview：按草稿文本算曲线预览。
     *
     * <p>编辑器里改模板/SVID 时不用先保存再开会话——直接看"这份配置会画出什么曲线"。
     * 时间窗相对模拟时钟的 0..N 毫秒（草稿没有运行时态，从种子确定性重放）。</p>
     */
    void handleConfigPreview(HttpExchange ex) throws IOException {
        /* HttpServer 按前缀匹配：/api/v1/config-previewXYZ 也会进这里 */
        if (!requireExactPath(ex, ApiPaths.CONFIG_PREVIEW)) {
            return;
        }
        /* 草稿预览会触发一次完整编译与临时文件写入：和同文件其它写路径同属 OPERATOR。
           鉴权放在方法检查之前：没凭据的请求不该先知道"这里有这条路"（405） */
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        long fromMs = 0L;
        long toMs = 60_000L;
        int buckets = 120;
        boolean withEvents = true;
        java.util.Set<Integer> svids = new java.util.LinkedHashSet<>();
        String query = ex.getRequestURI().getRawQuery();
        if (query != null && !query.isEmpty()) {
            try {
                for (String pair : query.split("&")) {
                    int eq2 = pair.indexOf('=');
                    if (eq2 <= 0) {
                        continue;
                    }
                    String key = pair.substring(0, eq2);
                    String value = pair.substring(eq2 + 1);
                    switch (key) {
                        case "from" -> fromMs = Long.parseLong(value);
                        case "to" -> toMs = Long.parseLong(value);
                        case "buckets" -> buckets = Integer.parseInt(value);
                        case "withEvents" -> withEvents = !"false".equalsIgnoreCase(value) && !"0".equals(value);
                        default -> { }
                    }
                }
            } catch (NumberFormatException e) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-query\"}");
                return;
            }
        }
        /* 与 /preview 同一套边界：不校验就会把 0 桶送进 compute 里做除法 */
        if (toMs <= fromMs) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-range\"}");
            return;
        }
        /* 草稿预览同样会跑 EventSimulator：窗口上限必须与实时预览一致，
           否则超大窗口会被下层异常吞成 422 config-invalid，把 CPU 预算问题误报成配置错误。
           windowMs < 0 捕获 to-from 溢出。 */
        long windowMs = toMs - fromMs;
        if (windowMs < 0 || windowMs > MAX_PREVIEW_WINDOW_MS) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"range-too-large\"}");
            return;
        }
        if (buckets < 1 || buckets > 500) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-buckets\"}");
            return;
        }

        String text = readBody(ex, MAX_CONFIG_BYTES);
        String rawSvids = ex.getRequestURI().getRawQuery();
        if (rawSvids != null) {
            for (String pair : rawSvids.split("&")) {
                if (pair.startsWith("svids=")) {
                    try {
                        for (String piece : pair.substring("svids=".length()).split(",")) {
                            if (!piece.isBlank()) {
                                svids.add(Integer.parseInt(piece.trim()));
                            }
                        }
                    } catch (NumberFormatException e) {
                        respond(ex, 400, "{\"ok\":false,\"error\":\"bad-svids\"}");
                        return;
                    }
                }
            }
        }

        String json = this.context.configPreviewJson(text, fromMs, toMs, buckets, svids, withEvents);
        if (json == null) {
            respond(ex, 422, "{\"ok\":false,\"error\":\"config-invalid\"}");
            return;
        }
        respond(ex, 200, json);
    }


    /**
     * GET /api/v1/configs：配置目录列表。
     *
     * <p>POST 同一个路径是"新建"：给个文件名，后端生成一份能直接编译的骨架。
     * 新建与保存分开，是因为两者的语义完全不同——
     * 新建是"给我一个起点"，保存是"把这段内容写成这样"。
     * </p>
     */
    void handleConfigs(HttpExchange ex) throws IOException {
        if (!requireExactPath(ex, ApiPaths.CONFIGS)) {
            return;
        }
        if ("GET".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.VIEWER)) {
                return;
            }
            respond(ex, 200, "{\"configs\":" + this.context.configsJson() + "}");
            return;
        }

        if ("POST".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.OPERATOR)) {
                return;
            }
            this.createConfig(ex);
            return;
        }

        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }
        respondMethodNotAllowed(ex, "GET, POST");
    }


    /**
     * POST /api/v1/configs：新建一份配置。
     *
     * <p>体是 {@code {"name":"新配置.json"}}；可选 {@code "template"} 选内置
     * 设备模板（目录见 GET /api/v1/config-templates），缺省是空骨架。
     * </p>
     */
    void createConfig(HttpExchange ex) throws IOException {
        String body = readBody(ex);

        NewConfigRequest request = newConfigRequestFrom(body);
        if (request == null) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"missing-name\"}");
            return;
        }

        ConfigResult result = this.context.createConfig(request.name(), request.templateId());
        audit(ex, "config-create", request.name(),
                "template=" + request.templateId() + " outcome=" + result.outcome());
        switch (result.outcome()) {
            case OK -> respond(ex, 201, "{\"ok\":true,\"name\":\"" + json(request.name()) + "\"}");
            case CONFLICT -> respond(ex, 409, "{\"ok\":false,\"error\":\"config-exists\"}");
            /* 名字非法要说清是哪个名字、为什么不行，不能笼统回一句"创建失败" */
            case NOT_FOUND, INVALID -> respond(ex, 400, problemsJson(false, result.problems()));
            default -> respond(ex, 500, "{\"ok\":false,\"error\":\"create-failed\"}");
        }
    }


    /** 从请求体里取 name 与可选 template 字段；体不是对象或缺 name 时返回 {@code null}。 */
    static NewConfigRequest newConfigRequestFrom(String body) {
        try {
            com.shimizukenta.jsonhub.JsonHub root =
                    com.shimizukenta.jsonhub.JsonHub.fromJson(body);
            if (!root.isObject()) {
                return null;
            }
            String name = str(root, "name").trim();
            if (name == null) {
                return null;
            }
            /* 模板缺省给空骨架（DeviceTemplates 在 runtime 层，这里只认同一字符串约定）：
               模板字段写错值走"未知模板"问题清单，不在这里拦。JsonHub.get 缺键会抛，先 containsKey */
            String templateId = str(root, "template").trim();
            if (templateId.isEmpty()) {
                templateId = "bare";
            }
            return new NewConfigRequest(name, templateId);
        } catch (RuntimeException e) {
            return null;
        }
    }


    /**
     * GET /api/v1/config-templates：内置设备模板目录。
     *
     * <p>新建配置的选型列表：id 是 POST /api/v1/configs 里 {@code template}
     * 字段的取值，label/description 给界面显示。</p>
     */
    void handleConfigTemplates(HttpExchange ex) throws IOException {
        this.templates.handleConfigTemplates(ex);
    }

    /** GET /api/v1/templates：内置 + 自定义模板；POST 新建自定义模板。 */
    void handleTemplates(HttpExchange ex) throws IOException {
        this.templates.handleTemplates(ex);
    }

    /** GET/PUT/DELETE /api/v1/templates/{id}。 */
    void handleTemplatePath(HttpExchange ex) throws IOException {
        this.templates.handleTemplatePath(ex);
    }

    /**
     * GET /api/v2/param-templates：全部参数模板（条目带模板体，设备绑定不用二次请求）；
     * POST 新建/更新（体是 {@code {"id"?,"name","description","body"}}，id 空 = 新建）。
     */
    void handleParamTemplatesV2(HttpExchange ex) throws IOException {
        this.templates.handleParamTemplatesV2(ex);
    }

    /** DELETE /api/v2/param-templates/{id}；内置模板拒绝（409）。 */
    void handleParamTemplateV2Path(HttpExchange ex) throws IOException {
        this.templates.handleParamTemplateV2Path(ex);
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
        this.deviceRuntime.handleDeviceV2(ex);
    }

    /**
     * v2:设备配置版本历史(GET /api/v2/devices/{name}/config/revisions)。
     */
    void handleConfigRevisionsV2(HttpExchange ex) throws IOException {
        this.deviceRuntime.handleConfigRevisionsV2(ex);
    }

    /**
     * POST /api/v1/devices/bulk：批量新建设备，一台一份配置。
     *
     * <p>体形如 {@code {"template":"etch","prefix":"dev-","start":1,"count":5,
     * "portBase":5100,"bindHost":"0.0.0.0","passive":true,"startNow":true}}。
     * 第 i 台的设备名与配置文件名都是「前缀 + 序号」（序号从 {@code start} 起），
     * device-id 一律 0；端口从 {@code portBase} 起逐台 +1。</p>
     *
     * <p>设备名唯一：整批名字里只要有一个已经存在，就<b>一台都不建</b>并回 409，
     * {@code conflicts} 列出撞上的名字。建到一半才发现重名，会留下半批设备
     * 让人自己收拾；宁可整批重来，让用户改前缀或起始序号。</p>
     */
    void createDevicesBulk(HttpExchange ex) throws IOException {
        /* HttpServer 按前缀匹配：/api/v1/devices/bulkXYZ 也会进这里，
           拼错的批量建端点会真的建出一批设备。 */
        if (!requireExactPath(ex, ApiPaths.DEVICES_BULK)) {
            return;
        }
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.VIEWER)) {
                return;
            }
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }

        String body = readBody(ex);

        DeviceBatch.Request request;
        try {
            com.shimizukenta.jsonhub.JsonHub root =
                    com.shimizukenta.jsonhub.JsonHub.fromJson(body);
            if (!root.isObject()) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-json\"}");
                return;
            }
            String templateId = optionalString(root, "template");
            String prefix = optionalString(root, "prefix");
            Integer start = optionalInt(root, "start", n -> n >= 0);
            Integer count = optionalInt(root, "count", n -> n >= 1 && n <= 100);
            Integer portBase = optionalInt(root, "portBase", n -> n >= 1 && n <= 65535);
            if (prefix == null || prefix.isBlank() || count == null || portBase == null) {
                respond(ex, 400, "{\"ok\":false,\"error\":\"bad-request\","
                        + "\"message\":\"prefix / count(1..100) / portBase 都必填\"}");
                return;
            }
            com.shimizukenta.jsonhub.JsonHub passiveNode = root.get("passive");
            boolean passive = passiveNode == null || passiveNode.optionalBoolean().orElse(true);
            com.shimizukenta.jsonhub.JsonHub startNowNode = root.get("startNow");
            boolean startNow = startNowNode == null || startNowNode.optionalBoolean().orElse(true);
            String bindHost = optionalString(root, "bindHost");
            request = new DeviceBatch.Request(templateId, prefix, start == null ? 1 : start,
                    count, portBase, bindHost, passive, startNow);
        } catch (RuntimeException e) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-json\"}");
            return;
        }

        DeviceBatch.Result result = this.context.createDevicesBatch(request);
        if (result.hasProblems()) {
            /* 入参不合法（前缀带斜杠、台数越界…）是调用方的错，回 400。
               不能走 409：那是「名字已被占用」的语义，会让用户去改一个没问题的地方 */
            audit(ex, "device-bulk-create", request.prefix(), "bad-request");
            respond(ex, 400, bulkJson(result));
            return;
        }
        if (result.hasConflicts()) {
            audit(ex, "device-bulk-create", request.prefix(),
                    "conflict=" + String.join(",", result.conflicts()));
            respond(ex, 409, bulkJson(result));
            return;
        }
        audit(ex, "device-bulk-create", request.prefix(),
                "created=" + result.created().size() + " failed=" + result.failed().size());
        /* 一台都没建成不是 201：调用方看 created 为空会以为"至少建了一些" */
        int status = result.created().isEmpty() ? 422 : 201;
        respond(ex, status, bulkJson(result));
    }

    /** 批量新建的结果 JSON。 */
    private static String bulkJson(DeviceBatch.Result result) {
        StringBuilder sb = new StringBuilder(128);
        /* 信封与其它端点一致：ok 表示"这批请求本身被处理了"，
           逐台成败在 created/failed/conflicts 里说。
           没有 ok 的批量结果，脚本按统一信封解析会直接失败。 */
        sb.append("{\"ok\":true,\"created\":[");
        for (int i = 0; i < result.created().size(); i++) {
            DeviceBatch.Created item = result.created().get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append("{\"name\":\"").append(json(item.name()))
                    .append("\",\"deviceName\":\"").append(json(item.deviceName()))
                    .append("\",\"port\":").append(item.port())
                    .append(",\"deviceId\":").append(item.deviceId())
                    .append(",\"sessionId\":\"").append(json(item.sessionId()))
                    .append("\",\"sessionError\":\"").append(json(item.sessionError()))
                    .append("\"}");
        }
        sb.append("],\"failed\":[");
        for (int i = 0; i < result.failed().size(); i++) {
            DeviceBatch.Failed item = result.failed().get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append("{\"name\":\"").append(json(item.name()))
                    .append("\",\"error\":\"").append(json(item.error()))
                    .append("\",\"message\":\"").append(json(item.message()))
                    .append("\"}");
        }
        sb.append("],\"conflicts\":[");
        for (int i = 0; i < result.conflicts().size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(json(result.conflicts().get(i))).append('"');
        }
        sb.append("],\"problems\":[");
        for (int i = 0; i < result.problems().size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(json(result.problems().get(i))).append('"');
        }
        return sb.append("]}").toString();
    }


    /**
     * 单份配置的读取、校验、保存与删除。
     *
     * <p>读是 {@link ApiRole#VIEWER}；保存与删除是 {@link ApiRole#OPERATOR}：
     * 配置决定了下一台设备长什么样，改它属于"会改变设备状态"的那一类，
     * 和触发 CEID、增删会话同属一级。
     * </p>
     */
    void handleConfigPath(HttpExchange ex) throws IOException {
        /* 分段保存：PUT /api/v1/configs/{name}/sections（2026-11-18） */
        if (isSectionsPath(ex)) {
            if (!"PUT".equalsIgnoreCase(ex.getRequestMethod())) {
                respondMethodNotAllowed(ex, "PUT");
                return;
            }
            if (!requireRole(ex, ApiRole.OPERATOR)) {
                return;
            }
            this.saveConfigSections(ex);
            return;
        }
        if ("PUT".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.OPERATOR)) {
                return;
            }
            this.saveConfig(ex);
            return;
        }

        if ("DELETE".equalsIgnoreCase(ex.getRequestMethod())) {
            if (!requireRole(ex, ApiRole.OPERATOR)) {
                return;
            }
            this.deleteConfig(ex);
            return;
        }

        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }

        if ("GET".equalsIgnoreCase(ex.getRequestMethod())) {
            this.readConfig(ex);
            return;
        }
        if ("POST".equalsIgnoreCase(ex.getRequestMethod())) {
            this.validateConfig(ex);
            return;
        }

        respondMethodNotAllowed(ex, "GET, POST, PUT, DELETE");
    }


    /**
     * GET /api/v1/configs/{name}：回原文。
     *
     * <p>回的是<b>原文</b>而不是模型反序列化结果：编辑器必须看到用户写的每一个键。
     * </p>
     */
    void readConfig(HttpExchange ex) throws IOException {
        String name = configNameFromPath(ex);
        if (name == null || isValidatePath(ex)) {
            /* 校验子路径只回校验结果：把 GET 打上去却拿到整份配置正文，
               等于把"只校验"变成了"偷偷读配置"。 */
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-path\"}");
            return;
        }

        /* 正文与 mtime 必须一次取：分两次读到「旧正文 + 新 mtime」时，
           编辑器带着"正确的" If-Match 保存，反而绕过并发保护覆盖别人的修改。 */
        ApiContext.ConfigSnapshot snapshot = this.context.configSnapshot(name);
        if (snapshot == null) {
            respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }

        /* 标准 ETag：并发保护靠它，客户端也能直接拿它当 If-Match 带回来。
           正文里的 modifiedMs 保留（旧前端读的是它）。 */
        String etag = configEtag(snapshot.modifiedMs());
        if (etag != null) {
            ex.getResponseHeaders().set("ETag", etag);
        }

        String meta = snapshot.modifiedMs() == null ? "" : ",\"modifiedMs\":" + snapshot.modifiedMs();
        respond(ex, 200, "{\"name\":\"" + json(name) + "\",\"text\":\"" + json(snapshot.text()) + "\"" + meta + "}");
    }


    /**
     * 配置的 ETag：拿修改时间当强校验器。
     *
     * <p>没有修改时间就没有 ETag——宁可没有头，也不要给一个永远不变的假校验器：
     * 客户端拿它当 If-Match 带回来会一直"匹配成功"，并发保护形同虚设。</p>
     *
     * @param modifiedMs 修改时间（epoch 毫秒）
     * @return 形如 {@code "1700000000000"} 的 ETag；{@code null} 表示没有
     */
    static String configEtag(Long modifiedMs) {
        return modifiedMs == null ? null : "\"" + modifiedMs + "\"";
    }


    /**
     * POST /api/v1/configs/{name}/validate：只校验不落盘。
     *
     * <p>和"保存"分开，是因为保存一步就写盘了。用户想先确认自己这份改动能不能编译，
     * 不该被迫先覆盖一份能用的配置。
     * </p>
     */
    void validateConfig(HttpExchange ex) throws IOException {
        String name = configNameFromPath(ex);
        if (name == null || !isValidatePath(ex)) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-path\"}");
            return;
        }

        String text = readBody(ex, MAX_CONFIG_BYTES);

        List<String> problems = this.context.validateConfig(text);
        respond(ex, 200, problemsJson(problems.isEmpty(), problems));
    }


    /**
     * PUT /api/v1/configs/{name}：校验通过后原子落盘。
     *
     * <p>请求体就是配置原文，不包一层 JSON 包装：
     * 编辑器里那份文本应当能原样发出去、原样存回来，中间任何一层转义都只会制造差异。
     * </p>
     */
    void saveConfig(HttpExchange ex) throws IOException {
        String name = configNameFromPath(ex);
        if (name == null || isValidatePath(ex)) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-path\"}");
            return;
        }

        String text = readBody(ex, MAX_CONFIG_BYTES);

        /* If-Match：编辑器把 GET 时拿到的 modifiedMs 原样带回来；编辑期间文件被别人改过就拒绝覆盖 */
        Long expectedModifiedMs;
        try {
            expectedModifiedMs = ifMatch(ex);
        } catch (BadIfMatchException e) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-if-match\"}");
            return;
        }

        ConfigResult result = this.context.saveConfig(name, text, expectedModifiedMs);
        audit(ex, "config-save", name, "outcome=" + result.outcome() + " bytes=" + text.length());
        switch (result.outcome()) {
            case OK -> respond(ex, 200, "{\"ok\":true,\"name\":\"" + json(name) + "\"}");
            /* 内容不合法用 422：请求本身没毛病，是内容过不了关，和 400 的"body 坏了"不是一回事 */
            case INVALID -> respond(ex, 422, problemsJson(false, result.problems()));
            /* 编辑期间文件被改过：用 409 Conflict，让编辑器提示重新载入 */
            case CONFLICT -> respond(ex, 409, problemsJson(false, result.problems()));
            /* 名字非法：这是请求字段的问题，不是"文件没找到" */
            case NOT_FOUND -> respond(ex, 400, problemsJson(false, result.problems()));
            case FAILED -> respond(ex, 500, problemsJson(false, result.problems()));
        }
    }


    /**
     * PUT /api/v1/configs/{name}/sections：按段保存（2026-11-18）。
     *
     * <p>请求体是 {@code {"sections":{"cycle":{...}}}}，每段只带该页自己的节点。
     * 服务端按段替换、整份编译、跑三道守卫后落盘，响应回实际变化的段与影响级别。</p>
     */
    void saveConfigSections(HttpExchange ex) throws IOException {
        String name = configNameFromPath(ex);
        if (name == null) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-path\"}");
            return;
        }
        String body = readBody(ex, MAX_CONFIG_BYTES);
        Long expectedModifiedMs;
        try {
            expectedModifiedMs = ifMatch(ex);
        } catch (BadIfMatchException e) {
            /* 坏掉的 If-Match 必须回 400：当成"没带"等于悄悄关掉并发保护，
               后写的人直接覆盖先写的人——这正是这段代码要防的事。 */
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-if-match\"}");
            return;
        }
        boolean confirmOverwrite = queryFlag(ex, "confirmOverwrite");
        ApiContextConfigOps.SectionSaveResult result =
                this.context.saveConfigSections(name, body, expectedModifiedMs, confirmOverwrite);
        audit(ex, "config-save-section", name, "status=" + result.status());
        respond(ex, result.status(), result.json());
    }

    /**
     * If-Match 头 → 修改时间（epoch 毫秒）。
     *
     * <p>同时接受标准 ETag 写法（{@code "1700000000000"}）与旧客户端的裸毫秒
     * （{@code 1700000000000}）：前端现在发的是后者，换成标准写法不能把界面打死。</p>
     *
     * <p>解析不出来就抛 {@link BadIfMatchException}：把坏掉的 If-Match 当成"没带"
     * 等于悄悄关掉并发保护（后写的人直接覆盖先写的人），必须让调用方回 400。</p>
     *
     * @param ex 交换
     * @return 修改时间；没带 If-Match 时返回 {@code null}（表示不检查）
     */
    static Long ifMatch(HttpExchange ex) {
        String value = ex.getRequestHeaders().getFirst("If-Match");
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        if (trimmed.length() >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
            trimmed = trimmed.substring(1, trimmed.length() - 1);
        }
        try {
            return Long.valueOf(trimmed);
        } catch (NumberFormatException e) {
            throw new BadIfMatchException();
        }
    }

    /** If-Match 头不合法：必须回 400 {@code bad-if-match}，不能当成"没带"。 */
    static final class BadIfMatchException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        BadIfMatchException() {
            super("bad-if-match");
        }
    }

    /** 查询串里是否有该开关（{@code ?confirmOverwrite=1}）。 */
    private static boolean queryFlag(HttpExchange ex, String name) {
        String query = ex.getRequestURI().getRawQuery();
        if (query == null || query.isEmpty()) {
            return false;
        }
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            String key = eq < 0 ? pair : pair.substring(0, eq);
            String value = eq < 0 ? "" : pair.substring(eq + 1);
            if (key.equals(name)) {
                return value.isEmpty() || "1".equals(value) || "true".equalsIgnoreCase(value);
            }
        }
        return false;
    }

    /**
     * DELETE /api/v1/configs/{name}：从设备清单里删掉一台设备。
     *
     * <p>删之前先停掉它对应的会话（否则端口还占着、清单里却查不到是谁），
     * 库里只做软删：配置正文与版本历史留着，名字可以重新使用。</p>
     */
    void deleteConfig(HttpExchange ex) throws IOException {
        String name = configNameFromPath(ex);
        if (name == null || isValidatePath(ex)) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-path\"}");
            return;
        }

        ConfigResult result = this.context.deleteConfig(name);
        audit(ex, "config-delete", name, "outcome=" + result.outcome());
        switch (result.outcome()) {
            case OK -> respond(ex, 200, "{\"ok\":true,\"name\":\"" + json(name) + "\"}");
            /* 已经删掉了 / 本来就不存在：都不是错误，但要让调用方知道"没删到东西" */
            case NOT_FOUND -> respond(ex, 404, problemsJson(false, result.problems()));
            default -> respond(ex, 500, problemsJson(false, result.problems()));
        }
    }


    /** 问题清单的 JSON。 */
    static String problemsJson(boolean valid, List<String> problems) {
        StringBuilder sb = new StringBuilder("{\"ok\":").append(valid)
                .append(",\"valid\":").append(valid)
                .append(",\"problems\":[");
        for (int i = 0; i < problems.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(json(problems.get(i))).append('"');
        }
        return sb.append("]}").toString();
    }


    /** 取路径里的配置名；形状不对时返回 {@code null}。 */
    static String configNameFromPath(HttpExchange ex) {
        String path = ex.getRequestURI().getPath();
        if (path == null || !path.startsWith(ApiPaths.CONFIG_PREFIX)) {
            return null;
        }

        String rest = path.substring(ApiPaths.CONFIG_PREFIX.length());
        if (rest.isEmpty()) {
            return null;
        }

        String[] parts = rest.split("/");
        if (parts.length == 1 && !parts[0].isEmpty()) {
            /* getPath() 已解码：不要再 decode，含 % 的名字会被解坏 */
            return parts[0];
        }
        if (parts.length == 2 && !parts[0].isEmpty()
                && (ApiPaths.VALIDATE_SUFFIX.equals(parts[1]) || ApiPaths.SECTIONS_SUFFIX.equals(parts[1]))) {
            return parts[0];
        }
        return null;
    }


    /** 请求是否打在分段保存子路径上（{@code /configs/<name>/sections}）。 */
    static boolean isSectionsPath(HttpExchange ex) {
        String path = ex.getRequestURI().getPath();
        if (path == null || !path.startsWith(ApiPaths.CONFIG_PREFIX)) {
            return false;
        }
        String[] parts = path.substring(ApiPaths.CONFIG_PREFIX.length()).split("/");
        return parts.length == 2 && ApiPaths.SECTIONS_SUFFIX.equals(parts[1]);
    }

    /** 请求是否打在校验子路径上（必须恰好是 {@code /configs/<name>/validate} 两段）。 */
    static boolean isValidatePath(HttpExchange ex) {
        String path = ex.getRequestURI().getPath();
        if (path == null || !path.startsWith(ApiPaths.CONFIG_PREFIX)) {
            return false;
        }
        String[] parts = path.substring(ApiPaths.CONFIG_PREFIX.length()).split("/");
        return parts.length == 2 && ApiPaths.VALIDATE_SUFFIX.equals(parts[1]);
    }


    /** 路径段转整数；非数字返回 {@code null}（调用方按 400 处理）。 */
    static Integer intOrNull(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Integer.valueOf(value);
        } catch (NumberFormatException e) {
            return null;
        }
    }


    /**
     * 编辑类状态码的响应映射。
     *
     * <p>v2 把资源拆到了不同路径，但语义与 v1 编辑路径一致：
     * 201 新建、200 改/删、404 设备或条目不存在、409 冲突、400 请求体不合法。</p>
     */
    static void respondEditStatus(HttpExchange ex, int status) throws IOException {
        switch (status) {
            case 200, 201 -> respond(ex, status, "{\"ok\":true}");
            case 400 -> respond(ex, 400, "{\"ok\":false,\"error\":\"bad-request\"}");
            case 404 -> respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            case 409 -> respond(ex, 409, "{\"ok\":false,\"error\":\"conflict\"}");
            default -> respond(ex, 500, "{\"ok\":false,\"error\":\"edit-failed\"}");
        }
    }


    /**
     * 新建配置请求：文件名 + 设备模板 id。
     *
     * @param name       新配置文件名（须带 {@code .json}）
     * @param templateId 内置设备模板 id
     */
    private record NewConfigRequest(String name, String templateId) {
    }
}
