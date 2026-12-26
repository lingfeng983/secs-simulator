package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

import com.shimizukenta.jsonhub.JsonHub;
import com.sun.net.httpserver.HttpExchange;

/**
 * HTTP 处理器的共享底座：响应、鉴权、审计、请求体与查询参数解析。
 *
 * <p>原先这些都塞在 {@link HttpApiServer} 里，一个类两千多行、六个资源域的
 * 处理器混在一起。抽出这层之后，各资源域的处理器只关心自己的路由，
 * 共同的基础设施在这里改一处即可。</p>
 *
 * <p>鉴权与审计刻意从请求头重新解析身份，而不是把 Principal 穿透整条调用链：
 * 审计是旁路，不值得让每个 handler 多带一个参数。</p>
 */
abstract class HttpSupport {

    /** 请求体上限：创建会话只需要一个配置名，给 4 KiB 已经很宽裕。 */
    static final int MAX_BODY_BYTES = 4096;

    /**
     * 配置正文上限。
     *
     * <p>和 {@link #MAX_BODY_BYTES} 分开：配置正文是一整份设备定义，
     * 几百字节的设备还能编，真实的多腔体配置轻松几十 KB。</p>
     */
    static final int MAX_CONFIG_BYTES = 256 * 1024;

    /** 手动发送 SML 的正文上限。 */
    static final int MAX_SML_BYTES = 64 * 1024;

    /**
     * 读完一个请求体的时间上限（毫秒）。
     *
     * <p>防慢速正文攻击：声明 1 字节、然后每秒发 1 字节，只靠
     * {@code Content-Length} 预检是拦不住的。每读一块就检查一次总耗时，
     * 超了按「读超时」处理（408）——与「正文太大」（413）分开报，
     * 客户端才知道该重试还是该减小载荷。对端完全不动的情形由服务器层的
     * 单请求 deadline 兜底（HttpExchange 不暴露 socket，设不了 SO_TIMEOUT）。</p>
     *
     * <p>测试可用 {@code -Dsecssim.http.readDeadlineMs=...} 调小，
     * 否则验证 408 要等满 15 秒。</p>
     */
    static final long READ_DEADLINE_MS_DEFAULT = 15_000L;

    /** 读完一个请求体的时间上限（纳秒）；每次读取时取，便于测试调小。 */
    private static long readDeadlineNanos() {
        return Long.getLong("secssim.http.readDeadlineMs", READ_DEADLINE_MS_DEFAULT) * 1_000_000L;
    }

    /**
     * 单次曲线预览窗口的最大跨度（24 小时）。
     *
     * <p>{@code EventSimulator} 按 100ms 步长推进，窗口越大推进次数越多；
     * 预览是纯读接口，任意来源都能发起（跨域已全放行），没有上限等于给了一个
     * 无需读取响应就能耗尽本机 CPU 的入口。实时预览与草稿预览共用同一条边界。</p>
     */
    static final long MAX_PREVIEW_WINDOW_MS = 24L * 60L * 60L * 1000L;

    /** 运行时上下文。 */
    protected final ApiContext context;

    /** 访问控制（认证与角色）。 */
    protected final AccessControl access;

    /** 审计出口；{@code null} 表示不审计。 */
    private final AuditSink audit;

    HttpSupport(ApiContext context, AccessControl access, AuditSink audit) {
        this.context = context;
        this.access = access;
        this.audit = audit;
    }

    /* ===== 鉴权与审计 ===== */

    /**
     * 要求调用方至少具备某角色。
     *
     * <p>内部工具直连访问：身份恒为本机管理员，这里不会拒绝；保留角色判断是为了
     * 将来接入鉴权时只改 {@link AccessControl}，不用回头改每个 handler。</p>
     *
     * @return {@code true} 表示放行；否则已写出错误响应，调用方必须立即返回
     */
    protected boolean requireRole(HttpExchange ex, ApiRole required) throws IOException {
        AccessControl.Principal principal = authenticate(ex);
        if (principal == null) {
            respond(ex, 401, "{\"ok\":false,\"error\":\"unauthorized\"}");
            return false;
        }
        if (!principal.role().atLeast(required)) {
            audit(ex, "denied", ex.getRequestURI().getPath(),
                    "required=" + required + " role=" + principal.role().name().toLowerCase(Locale.ROOT));
            respond(ex, 403, "{\"ok\":false,\"error\":\"forbidden\",\"required\":\"" + required + "\"}");
            return false;
        }
        return true;
    }

    /**
     * 声明操作者用的请求头：界面里填的名字随请求带过来，写进审计。
     *
     * <p>值是<b>百分号编码的 UTF-8</b>：浏览器与 {@code java.net.http} 都不让请求头
     * 带非 Latin-1 字符，中文名字只能先编码再发。</p>
     */
    static final String ACTOR_HEADER = "X-Secs-Actor";

    /** 声明的名字最长取多少字符（审计一行放得下即可，超长截断）。 */
    private static final int MAX_ACTOR_LENGTH = 40;

    /**
     * 当前请求的操作者。
     *
     * <p>内部工具不做鉴权，身份判定仍然恒为本机管理员；但界面可以让用户声明自己
     * 叫什么（{@value #ACTOR_HEADER} 头），审计里就写这个名字而不是清一色的
     * {@code local}。<b>这是"知道是谁"，不是"证明是谁"</b>：名字可以随便填，
     * 也没有任何权限跟着它走（见 ADR-0023）。</p>
     *
     * @param ex 当前请求
     * @return 操作者（声明了名字就用声明的名字，角色不变）
     */
    protected AccessControl.Principal authenticate(HttpExchange ex) {
        AccessControl.Principal principal = this.access.authenticate();
        String declared = declaredActor(ex);
        if (principal == null || declared.isEmpty()) {
            return principal;
        }
        return new AccessControl.Principal(declared, principal.role());
    }

    /** 读请求头里声明的名字（先解开百分号编码，再规整）。 */
    private static String declaredActor(HttpExchange ex) {
        String raw = ex.getRequestHeaders().getFirst(ACTOR_HEADER);
        if (raw == null || raw.isBlank()) {
            return "";
        }
        String decoded;
        try {
            decoded = java.net.URLDecoder.decode(raw, java.nio.charset.StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            /* 不是合法的百分号编码：按原样用。名字只是审计里的一个标记，
               猜错不影响任何权限判定——本工具本来就不做鉴权。 */
            decoded = raw;
        }
        return normalizeActor(decoded);
    }

    /**
     * 规整声明的名字：去掉控制字符、压缩空白、截断到 {@value #MAX_ACTOR_LENGTH} 字符。
     *
     * @param raw 请求头原值；{@code null} 或空白返回空串
     * @return 规整后的名字
     */
    static String normalizeActor(String raw) {
        if (raw == null || raw.isBlank()) {
            return "";
        }
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (Character.isISOControl(c)) {
                /* 控制字符会把审计行里的分隔符顶乱，直接丢掉 */
                continue;
            }
            sb.append(c);
        }
        String cleaned = sb.toString().trim().replaceAll("\\s+", " ");
        return cleaned.length() > MAX_ACTOR_LENGTH ? cleaned.substring(0, MAX_ACTOR_LENGTH) : cleaned;
    }

    /**
     * 记录一条审计；没有审计器时静默跳过。
     *
     * <p>操作者取 {@link #authenticate(HttpExchange)}：界面声明了名字就写名字，
     * 没声明写 {@code local}；角色始终记录，便于日志格式保持稳定。</p>
     *
     * @param ex     当前请求
     * @param action 操作名
     * @param target 操作对象
     * @param detail 细节
     */
    protected void audit(HttpExchange ex, String action, String target, String detail) {
        AuditSink sink = this.audit;
        if (sink == null) {
            return;
        }
        AccessControl.Principal principal = authenticate(ex);
        if (principal == null) {
            return;
        }
        sink.record(principal.name(),
                principal.role().name().toLowerCase(Locale.ROOT),
                action, target, detail);
    }

    /* ===== 采集器命令的统一出口 ===== */

    /**
     * 把结构化的 {@link CollectorResult} 映射成状态码 + 响应体，并记审计。
     *
     * <p>以前这里靠 {@code result.contains("\"ok\":true")} 猜成败：配置错误消息里
     * 一旦带上这个子串（或任何回显内容含它），失败会被报成 200。状态码必须由枚举决定。</p>
     *
     * @param ex     交换
     * @param result 结构化结果
     * @param action 审计动作名
     * @param target 审计对象
     * @throws IOException 写响应失败
     */
    protected void respondCollector(HttpExchange ex, CollectorResult result,
                                    String action, String target) throws IOException {
        String body;
        int status;
        switch (result.outcome()) {
            case OK -> {
                status = 200;
                body = "{\"ok\":true}";
            }
            case UNKNOWN_HOST -> {
                status = 404;
                body = "{\"ok\":false,\"error\":\"host-sim-not-open\"}";
            }
            case NOT_CONFIGURED -> {
                status = 409;
                body = "{\"ok\":false,\"error\":\"collector-not-configured\",\"message\":"
                        + json(result.message()) + "}";
            }
            default -> {
                status = 400;
                body = "{\"ok\":false,\"error\":\"invalid-collector-config\",\"message\":"
                        + json(result.message()) + "}";
            }
        }
        audit(ex, action, target, "outcome=" + result.outcome());
        respond(ex, status, body);
    }

    /* ===== JSON 取值的空安全 ===== */

    /**
     * 取对象里的字符串字段，缺失时给空串。
     *
     * <p>{@link com.shimizukenta.jsonhub.JsonHub#get(CharSequence)} 在键不存在时
     * 返回 {@code null}，直接链 {@code .optionalString()} 会 NPE——
     * 请求体少一个字段就把整条连接打断，客户端只看到"连接被意外关闭"。
     * 这里统一兜住。</p>
     *
     * @param root JSON 对象
     * @param name 字段名
     * @return 字段值；缺失或非字符串时是空串
     */
    protected static String str(com.shimizukenta.jsonhub.JsonHub root, String name) {
        if (root == null) {
            return "";
        }
        com.shimizukenta.jsonhub.JsonHub value = root.get(name);
        return value == null ? "" : value.optionalString().orElse("");
    }

    /**
     * 取对象里的整数字段，缺失或非法时给 0。
     *
     * @param root JSON 对象
     * @param name 字段名
     * @return 字段值；缺失或非法时是 0
     */
    protected static int num(com.shimizukenta.jsonhub.JsonHub root, String name) {
        if (root == null) {
            return 0;
        }
        com.shimizukenta.jsonhub.JsonHub value = root.get(name);
        return value == null ? 0 : value.optionalInt().orElse(0);
    }

    /* ===== 请求体与查询参数 ===== */

    /** 读请求体（默认上限）。 */
    protected static String readBody(HttpExchange ex) throws IOException {
        return readBody(ex, MAX_BODY_BYTES);
    }

    /**
     * 请求体超过上限：调用方应回 413 {@code body-too-large}。
     *
     * <p>用异常而不是返回 {@code null}：正文超限与正文读超时是两回事，
     * 混成一个 {@code null} 时调用方只能二选一地回状态码，
     * 于是「慢速正文」被报成「太大」，
     * 客户端既不知道该减小载荷还是该重试。</p>
     */
    static final class BodyTooLargeException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        BodyTooLargeException() {
            super("body-too-large");
        }
    }

    /**
     * 读完请求体超时（慢速正文）：调用方应回 408 {@code request-timeout}。
     *
     * <p>与 {@link BodyTooLargeException} 分开的原因同上：
     * 「对端一个字都不发」和「对端发了太多」要能分开报，
     * 否则运维只能靠猜。</p>
     */
    static final class BodyReadTimeoutException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        BodyReadTimeoutException() {
            super("request-timeout");
        }
    }

    /**
     * 读请求体并限制长度。
     *
     * @param ex    交换
     * @param limit 字节上限
     * @return 正文
     * @throws IOException              读失败
     * @throws BodyTooLargeException    正文超过上限（应回 413）
     * @throws BodyReadTimeoutException 读完正文超时（应回 408）
     */
    protected static String readBody(HttpExchange ex, int limit) throws IOException {
        /* 先看声明的长度：Content-Length 巨大 + 每秒 1 字节是打满请求线程的标准手法，
           不预检就会一直阻塞在 readNBytes 上。 */
        String declared = ex.getRequestHeaders().getFirst("Content-Length");
        if (declared != null && !declared.isBlank()) {
            try {
                if (Long.parseLong(declared.trim()) > limit) {
                    throw new BodyTooLargeException();
                }
            } catch (NumberFormatException ignored) {
                /* 非法 Content-Length 交给下面的读取与 JDK 处理 */
            }
        }
        /* 声明值不可信（而且 chunked 请求根本没有 Content-Length），所以自己分块读，
           每读一块检查一次总耗时——否则「声明 1 字节、每秒发 1 字节」能把一个
           请求线程占满整整 120 秒的服务器 deadline。 */
        long deadline = System.nanoTime() + readDeadlineNanos();
        byte[] buffer = new byte[8192];
        java.io.ByteArrayOutputStream collected = new java.io.ByteArrayOutputStream();
        /* 不在这里关请求体流：关掉它之后 JDK 会把这次交换标记成"已关闭"，
           后面再写响应就写不出去了——而"读超时"恰恰要在读完之前给出响应。
           请求体流由交换结束时统一回收。 */
        InputStream in = ex.getRequestBody();
        while (collected.size() <= limit) {
            int want = Math.min(buffer.length, limit + 1 - collected.size());
            int read = in.read(buffer, 0, want);
            if (read < 0) {
                break;
            }
            if (read == 0) {
                continue;
            }
            collected.write(buffer, 0, read);
            if (System.nanoTime() > deadline) {
                /* 慢速正文：对方还在慢慢发，不是"发得太多"。
                   两者必须分开报，否则客户端只会一直重试同一个慢请求。 */
                throw new BodyReadTimeoutException();
            }
        }
        byte[] bytes = collected.toByteArray();
        if (bytes.length > limit) {
            throw new BodyTooLargeException();
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }

    /** 读请求体，空正文视为非法。 */
    protected static String requireBody(HttpExchange ex) throws IOException {
        return requireBody(ex, MAX_BODY_BYTES);
    }

    /**
     * 读请求体，空正文视为非法；上限由调用方指定。
     *
     * <p>「超长」与「空」必须给不同的错误：把超长报成"请求体为空"，用户会去检查自己
     * 到底发了什么，而不是去查大小。运行时编辑（报告/事件/SVID）的正文可以很大，
     * 这些端点要用 {@link #MAX_CONFIG_BYTES}。</p>
     *
     * @param ex    交换
     * @param limit 字节上限
     * @return 正文
     * @throws IllegalArgumentException 正文为空
     */
    protected static String requireBody(HttpExchange ex, int limit) throws IOException {
        String body = readBody(ex, limit);
        if (body.trim().isEmpty()) {
            throw new IllegalArgumentException("请求体为空");
        }
        return body;
    }

    /**
     * 读请求体并解析成 JSON 对象；失败时已写出 400，调用方直接返回。
     *
     * <p>这里把三件以前各写各的事收到一处：</p>
     * <ul>
     *   <li>空正文 / 超过上限 → 400（而不是抛出去变 500）</li>
     *   <li>语法非法 → 400</li>
     *   <li>合法 JSON 但不是对象（{@code [1,2]} / {@code "x"} / {@code null}）→ 400</li>
     * </ul>
     *
     * <p>第三条尤其容易漏：{@code JsonHub.fromJson("[]")} 是成功的，紧接着
     * {@code root.get("name")} 抛 {@code JsonHubUnsupportedOperationException}，
     * 如果取值不在 {@code try} 内，客户端看到的就是 500「服务器出错」，
     * 而实际问题只是它发了个数组。</p>
     *
     * @param ex 交换
     * @return 解析出的对象；失败返回 {@code null}（响应已写出）
     * @throws IOException 写响应失败
     */
    protected JsonHub readJsonObject(HttpExchange ex) throws IOException {
        return readJsonObject(ex, MAX_BODY_BYTES);
    }

    /**
     * 读请求体并解析成 JSON 对象，正文上限由调用方指定。
     *
     * @param ex    交换
     * @param limit 字节上限
     * @return 解析出的对象；失败返回 {@code null}（响应已写出）
     * @throws IOException 写响应失败
     */
    protected JsonHub readJsonObject(HttpExchange ex, int limit) throws IOException {
        /* 正文超限由 readBody 抛 BodyTooLargeException 表达，
           由服务器统一出口回 413 body-too-large：各端点不必各写一遍。 */
        String raw = readBody(ex, limit);
        if (raw.isBlank()) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
            return null;
        }
        JsonHub request;
        try {
            request = JsonHub.fromJson(raw);
        } catch (RuntimeException e) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
            return null;
        }
        if (request == null || !request.isObject()) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
            return null;
        }
        return request;
    }

    /**
     * 解析 {@code limit} 查询参数，缺省给 {@code dflt}，越界或非法返回 {@code -1}。
     *
     * <p>以前是手写 {@code Integer.parseInt(pair.substring(6))}：{@code ?limit=abc}
     * 直接抛 {@code NumberFormatException} 变 500；不设上限则一次查询就能把整张
     * 报文表拉进内存。非法值返回哨兵而不是悄悄用默认值——静默兜底会让调用方
     * 以为自己传对了。</p>
     *
     * @param ex   交换
     * @param dflt 缺省值
     * @param max  允许的最大值
     * @return 解析结果；非法或越界返回 {@code -1}
     */
    protected static int limitOrBad(HttpExchange ex, int dflt, int max) {
        Map<String, String> query = parseQuery(ex.getRequestURI().getQuery());
        String raw = query.get("limit");
        if (raw == null || raw.isBlank()) {
            return dflt;
        }
        try {
            int value = Integer.parseInt(raw.trim());
            return value < 1 || value > max ? -1 : value;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    /** 解析查询串为键值表。 */
    protected static Map<String, String> parseQuery(String query) {
        Map<String, String> result = new HashMap<>();
        if (query == null || query.isEmpty()) {
            return result;
        }
        for (String pair : query.split("&")) {
            if (pair.isEmpty()) {
                continue;
            }
            int eq = pair.indexOf('=');
            if (eq < 0) {
                result.put(decode(pair), "");
            } else {
                result.put(decode(pair.substring(0, eq)), decode(pair.substring(eq + 1)));
            }
        }
        return result;
    }

    /** URL 解码。 */
    protected static String decode(String value) {
        return URLDecoder.decode(value, StandardCharsets.UTF_8);
    }

    /** 取长整型查询参数；缺省或非法返回 {@code null}。 */
    protected static Long longParam(Map<String, String> query, String key) {
        String raw = query.get(key);
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Long.valueOf(raw);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** 取整型查询参数；缺省或非法返回 {@code null}。 */
    protected static Integer intParam(Map<String, String> query, String key) {
        String raw = query.get(key);
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return Integer.valueOf(raw);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * 取 JSON 对象的可选字符串字段。
     *
     * @param root JSON 对象
     * @param key  字段名
     * @return 字段值；缺失或非字符串返回 {@code null}
     */
    protected static String optionalString(com.shimizukenta.jsonhub.JsonHub root, String key) {
        if (!root.containsKey(key)) {
            return null;
        }
        return root.get(key).optionalString().orElse(null);
    }

    /**
     * 取 JSON 对象的可选整数字段，并按范围校验。
     *
     * @param root  JSON 对象
     * @param key   字段名
     * @param valid 范围校验
     * @return 字段值；缺失或非法返回 {@code null}
     */
    protected static Integer optionalInt(com.shimizukenta.jsonhub.JsonHub root, String key,
                                        java.util.function.IntPredicate valid) {
        if (!root.containsKey(key)) {
            return null;
        }
        java.util.OptionalInt value = root.get(key).optionalInt();
        if (value.isEmpty() || !valid.test(value.getAsInt())) {
            return null;
        }
        return Integer.valueOf(value.getAsInt());
    }

    /* ===== 响应 ===== */

    /**
     * 最近一次响应的状态码，供访问日志读取。
     *
     * <p>{@link HttpExchange} 不暴露已发送的状态码，而访问日志又必须记它——
     * 没有状态码的访问日志只能证明"有人来过"，不能证明"他拿到了什么"。
     * 这里在 {@link #respond} 里记一份，同一个请求线程上读回来即可。
     * 慢请求虽然换了线程执行，但写入与读取都在那个线程内，所以照样成立。</p>
     */
    private static final ThreadLocal<Integer> LAST_STATUS = new ThreadLocal<>();

    /** 当前线程最近一次响应的状态码；尚未响应时返回 {@code 0}。 */
    protected static int lastStatus() {
        Integer value = LAST_STATUS.get();
        return value == null ? 0 : value;
    }

    /** 清掉状态记录，避免线程池复用时串到下一个请求上。 */
    protected static void clearLastStatus() {
        LAST_STATUS.remove();
    }

    /**
     * 集合端点必须精确匹配路径，否则回 404。
     *
     * <p>{@code com.sun.net.httpserver} 按前缀匹配：注册 {@code /api/v1/sessions}
     * 之后，{@code /api/v1/sessionsabc} 也会进这个处理器并拿到 200 的集合。
     * 结果是拼错的端点永远看不到 404，调用方会把错路径当成成功。
     * 集合入口先断言精确相等。</p>
     *
     * @param ex       交换
     * @param expected 期望路径
     * @return 精确匹配返回 true；否则已写 404 并返回 false
     * @throws IOException 写响应失败
     */
    protected static boolean requireExactPath(HttpExchange ex, String expected) throws IOException {
        if (expected.equals(ex.getRequestURI().getPath())) {
            return true;
        }
        respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
        return false;
    }

    /**
     * 回 405：必须带 {@code Allow} 头（RFC 9110 §15.5.6）。
     *
     * <p>方法不允许时，客户端要靠 {@code Allow} 才知道这个资源支持哪些方法；
     * 没有这个头，调用方只能去猜或者干脆放弃。允许哪些方法在<b>方法分发处</b>
     * 最清楚，所以由调用方把清单传进来，而不是在这里猜。</p>
     *
     * @param ex      交换
     * @param allowed 允许的方法列表，如 {@code "GET, POST"}
     * @throws IOException 写响应失败
     */
    protected static void respondMethodNotAllowed(HttpExchange ex, String allowed) throws IOException {
        ex.getResponseHeaders().set("Allow", allowed);
        respond(ex, 405, "{\"ok\":false,\"error\":\"method-not-allowed\"}");
    }

    /** 回 JSON 正文。405 走 {@link #respondMethodNotAllowed}（带 Allow 头）。 */
    protected static void respond(HttpExchange ex, int status, String body) throws IOException {
        LAST_STATUS.set(status);
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().add("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }


    /** 回二进制正文；用于曲线预览等不适合 JSON 的负载。 */
    protected static void respondBinary(HttpExchange ex, String contentType,
                                       String filename, byte[] body) throws IOException {
        ex.getResponseHeaders().add("Content-Type", contentType);
        ex.getResponseHeaders().add("Content-Disposition",
                "attachment; filename=\"" + safeAttachmentName(filename) + "\"");
        ex.getResponseHeaders().add("Cache-Control", "no-store");
        ex.sendResponseHeaders(200, body.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(body);
        }
    }

    /**
     * 附件文件名收口。
     *
     * <p>{@code Content-Disposition} 是头，不是正文：文件名里的引号能提前闭合、
     * CR/LF 能注入新头、{@code /} 与 {@code \} 会把下载路径带到别处。
     * 这里只留 ASCII 字母数字与 {@code ._-}，其余换成 {@code _}；
     * 结果为空时回 {@code download}。</p>
     *
     * @param filename 原始文件名
     * @return 可安全放进头的文件名
     */
    protected static String safeAttachmentName(String filename) {
        String raw = filename == null ? "" : filename;
        StringBuilder safe = new StringBuilder(raw.length());
        for (int index = 0; index < raw.length(); index += 1) {
            char ch = raw.charAt(index);
            boolean ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
                    || (ch >= '0' && ch <= '9') || ch == '.' || ch == '_' || ch == '-';
            safe.append(ok ? ch : '_');
        }
        return safe.length() == 0 ? "download" : safe.toString();
    }

    /** 回 JSON Lines；浏览器会按附件下载，curl 拿到的是逐行 JSON。 */
    protected static void respondNdjson(HttpExchange ex, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().add("Content-Type", "application/x-ndjson; charset=utf-8");
        ex.getResponseHeaders().add("Content-Disposition", "attachment; filename=\"messages.jsonl\"");
        ex.getResponseHeaders().add("Cache-Control", "no-store");
        ex.sendResponseHeaders(200, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }

    /** JSON 字符串转义；控制字符一律转成 \\u00XX，避免拼出非法帧。 */
    protected static String json(String value) {
        if (value == null) {
            return "";
        }

        StringBuilder sb = new StringBuilder(value.length() + 8);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '\\' -> sb.append("\\\\");
                case '"' -> sb.append("\\\"");
                case '\r' -> sb.append("\\r");
                case '\n' -> sb.append("\\n");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.toString();
    }
}
