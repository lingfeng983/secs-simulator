package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import com.shimizukenta.secssim.app.event.NoticeEvent;
import com.shimizukenta.secssim.app.log.Log;
import com.shimizukenta.secssim.app.event.MessageEvent;
import com.sun.net.httpserver.HttpExchange;

/**
 * 流式推送域：一次性票据、SSE 连接、订阅者管理与看门狗。
 *
 * <p>票据与 SSE 是一对——{@code EventSource} 不能带请求头，只能用 URL 上的
 * 一次性票据换取连接，所以两者放在一起，状态不外泄。</p>
 */
final class StreamHandler extends HttpSupport {

    private static final Log.Facade LOG = Log.of(StreamHandler.class);

    /** 票据有效期：够浏览器建连即可，短到即使泄漏也基本无用。 */
    private static final Duration TICKET_TTL = Duration.ofSeconds(30L);

    /**
     * 单账号未消费票据上限。
     *
     * <p>过期清理只在签发时触发；若客户端反复申请却从不建 SSE，map 会在 TTL 窗口内
     * 无限增长。限制单账号未用票据数，超了就淘汰该账号最旧的一张——正常前端
     * （申请一张就立刻建连）永远不会碰到这个上限。</p>
     */
    private static final int MAX_TICKETS_PER_USER = 8;

    /** 心跳间隔：15 秒足够穿过常见代理的空闲超时，又不至于把界面刷爆。 */
    private static final Duration SSE_HEARTBEAT = Duration.ofSeconds(15L);

    /** 单个 SSE 连接的最长寿命；到点主动断开，浏览器会自动重连。 */
    private static final Duration SSE_MAX_LIFETIME = Duration.ofMinutes(10L);

    /**
     * 写入停滞判定：连续这么久没有任何一帧写成功，就认为客户端已经不读了。
     *
     * <p>正常连接每 15 秒至少有一次心跳，所以 60 秒无进展必然异常。
     * 测试可用 {@code -Dsecssim.sse.stallTimeoutMs=...} 调小。</p>
     */
    private static final long SSE_STALL_TIMEOUT_DEFAULT_MS = 60_000L;

    /**
     * 强制断开的执行器。
     *
     * <p>{@code exchange.close()} 在写线程被 TCP 卡住时自己也可能阻塞，所以不能
     * 在看门狗线程上做。但「每个订阅者起一根裸线程」等于把泄漏点从连接搬到线程：
     * 反复连上又卡住，线程数只增不减。固定 2 根 daemon 线程足够——卡住的 close
     * 迟早会返回，其余排队等着，也不会和写线程池（可能已满）互相饿死。</p>
     */
    private static final ExecutorService ABORT_EXECUTOR =
            java.util.concurrent.Executors.newFixedThreadPool(2, runnable -> {
                Thread thread = new Thread(runnable, "sse-abort");
                thread.setDaemon(true);
                return thread;
            });

    /** 看门狗巡检间隔。 */
    private static final long SSE_WATCHDOG_TICK_MS = 5_000L;

    /** 每个 SSE 订阅者的待发帧上限；满了丢最旧的一帧。 */
    private static final int SSE_QUEUE_FRAMES = 256;

    /**
     * 增量回放窗口：最多记住最近这么多帧。
     *
     * <p>必须小于 {@link #SSE_QUEUE_FRAMES}——回放是"先把积压帧压进订阅者队列，
     * 再开始写"，窗口比队列大就意味着一开始就丢最旧的那些，重连拿到的仍然有洞。</p>
     */
    private static final int SSE_REPLAY_FRAMES = 200;

    /** 回放窗口的字节上限：报文体可能很大（SML 原文），只按条数算会把内存撑爆。 */
    private static final long SSE_REPLAY_BYTES = 1024L * 1024L;

    /** SSE 线程数上限：每个连接一根线程，超出直接 503，而不是无限堆积。 */
    private static final int SSE_THREADS_MAX = 64;

    /** 票据随机源。 */
    private static final SecureRandom TICKET_RANDOM = new SecureRandom();

    /**
     * 帧序号 + 回放缓冲的互斥锁。
     *
     * <p>签发 id、写缓冲、投递给现有订阅者必须是一个原子动作；新连接要做的
     * "读缓冲补发、再登记进订阅者列表"也必须和它互斥。否则新连接会漏掉
     * 登记前一瞬发出的帧，或者同一帧既补发又实时投递两遍。</p>
     */
    private final Object frameLock = new Object();

    /** 最近一帧的序号（从 1 开始，0 表示还没有任何帧）。 */
    private long frameSeq;

    /** 最近帧的环形缓冲：给 {@code Last-Event-ID} 增量回放用。 */
    private final Deque<BufferedFrame> replayBuffer = new ArrayDeque<>(SSE_REPLAY_FRAMES + 1);

    /** 缓冲里当前占用的字符数（按帧文本长度估算）。 */
    private long replayBytes;

    /** 一次性票据：ticket -> 票据。 */
    private final ConcurrentHashMap<String, Ticket> tickets = new ConcurrentHashMap<>();

    /** 活跃订阅者。 */
    private final CopyOnWriteArrayList<Subscriber> subscribers = new CopyOnWriteArrayList<>();

    /** 订阅者队列满而丢帧的累计条数（运维指标用；队列里丢的总是最旧的一帧）。 */
    private final java.util.concurrent.atomic.AtomicLong droppedFrames =
            new java.util.concurrent.atomic.AtomicLong();

    /** SSE 专用线程池。 */
    private final ExecutorService sseExecutor;

    /** 看门狗：巡检写停滞的连接。 */
    private final ScheduledExecutorService watchdog;

    /** 停滞判定阈值。 */
    private final long stallTimeoutMs;

    StreamHandler(ApiContext context, AccessControl access, AuditSink audit,
                  ExecutorService sseExecutor, ScheduledExecutorService watchdog, long stallTimeoutMs) {
        super(context, access, audit);
        this.sseExecutor = sseExecutor;
        this.watchdog = watchdog;
        this.stallTimeoutMs = stallTimeoutMs;
    }


    /**
     * 签发一次性 SSE 票据。
     *
     * <p>{@code EventSource} 不能设置请求头，只能把凭据放进 URL。直接放口令会进
     * 访问日志和浏览器历史，而且长期有效；改成 30 秒、只能用一次的票据，
     * 即使被记下来也基本无法利用。
     * </p>
     */
    void handleTicket(HttpExchange ex) throws IOException {
        /* HttpServer 按前缀匹配：/api/v1/ticketXYZ 也会进这里 */
        if (!requireExactPath(ex, ApiPaths.TICKET)) {
            return;
        }
        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }

        long now = System.currentTimeMillis();
        this.tickets.entrySet().removeIf(entry -> entry.getValue().expiresAtMs() < now);

        String ticket = newTicket();
        AccessControl.Principal principal = this.authenticate(ex);
        this.evictOldestTicketOf(principal, MAX_TICKETS_PER_USER - 1);
        this.tickets.put(ticket, new Ticket(now + TICKET_TTL.toMillis(), principal));

        respond(ex, 200, "{\"ok\":true,\"ticket\":\"" + ticket + "\""
                + ",\"user\":\"" + json(principal.name()) + "\""
                + ",\"role\":\"" + json(principal.role().name().toLowerCase(Locale.ROOT)) + "\""
                + ",\"expiresInMs\":" + TICKET_TTL.toMillis() + "}");
    }


    /**
     * SSE 入口：用一次性票据鉴权（{@code EventSource} 无法带请求头），
     * 然后把长连接交给 SSE 专用池。
     *
     * <p>票据只能由通过鉴权的账号换取，因此持有票据即至少 {@link ApiRole#VIEWER}，
     * 这里不再重复判角色——报文流是只读的。
     * </p>
     */
    void handleEvents(HttpExchange ex) throws IOException {
        /* HttpServer 按前缀匹配：/api/v1/eventsXYZ 也会进这里 */
        if (!requireExactPath(ex, ApiPaths.EVENTS)) {
            return;
        }
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "GET");
            return;
        }

        String ticket = parseQuery(ex.getRequestURI().getRawQuery()).get("ticket");
        Ticket redeemed = consumeTicket(ticket);
        if (redeemed == null) {
            respond(ex, 401, "{\"ok\":false,\"error\":\"unauthorized\"}");
            return;
        }
        /* 报文流能看到全部会话的收发，谁在看要留痕：这是排障时最常问的一句话 */
        LOG.info("SSE 订阅者 {}（{}）已连接",
                redeemed.principal().name(),
                redeemed.principal().role().name().toLowerCase(Locale.ROOT));

        try {
            this.sseExecutor.execute(() -> this.streamEvents(ex));
        } catch (RejectedExecutionException e) {
            LOG.warn("SSE 连接数已达上限 {}，拒绝新连接", SSE_THREADS_MAX);
            respond(ex, 503, "{\"ok\":false,\"error\":\"too-many-streams\"}");
        }
    }


    /** 看门狗：把长时间写不动的连接踢掉，避免占着线程和队列。 */
    void sweepStalledStreams() {
        long now = System.currentTimeMillis();

        for (Subscriber subscriber : this.subscribers) {
            if (!subscriber.isStalled(now, this.stallTimeoutMs)) {
                continue;
            }
            if (this.subscribers.remove(subscriber)) {
                LOG.warn("SSE 连接 {} 秒无写入进展，主动断开", this.stallTimeoutMs / 1000);
                subscriber.abort();
            }
        }
    }


    /** payload 是否为合法 JSON 对象（解析失败按非对象处理，不抛异常）。 */
    private static boolean isJsonObject(String payload) {
        try {
            return com.shimizukenta.jsonhub.JsonHub.fromJson(payload).isObject();
        } catch (RuntimeException e) {
            return false;
        }
    }

    /**
     * 拼一帧 SSE。
     *
     * <p>不能让数据里的裸换行直接进帧：{@code data: {"a":"x\n\nevent: device-link"}}
     * 会被浏览器解析成「一行 data + 一个新事件」，等于伪造服务端事件。SSE 的规矩是
     * 多行数据每行都要带 {@code data:} 前缀（客户端会用 {@code \n} 拼回去，JSON 不变），
     * 这样任何字节都逃不出 data 字段。事件名同样只留安全字符。</p>
     *
     * @param event 事件名（非法字符会被丢掉）
     * @param data  数据（可含换行，逐行加前缀）
     * @return 完整帧，以空行结尾
     */
    static String sseFrame(String event, String data) {
        StringBuilder frame = new StringBuilder(64);
        String name = event == null ? "" : event.replaceAll("[^A-Za-z0-9_-]", "");
        frame.append("event: ").append(name.isEmpty() ? "message" : name).append('\n');
        String text = data == null ? "" : data;
        int start = 0;
        while (true) {
            int newline = text.indexOf('\n', start);
            String line = newline < 0 ? text.substring(start) : text.substring(start, newline);
            if (line.endsWith("\r")) {
                line = line.substring(0, line.length() - 1);
            }
            frame.append("data: ").append(line).append('\n');
            if (newline < 0) {
                break;
            }
            start = newline + 1;
        }
        return frame.append('\n').toString();
    }

    /**
     * 拼一帧带序号的 SSE。
     *
     * <p>{@code id:} 是 SSE 的原生字段：浏览器把它记在 {@code EventSource.lastEventId} 上，
     * 重连时可以带回来。我们的前端每次重连都新建 {@code EventSource}（票据只能换新的），
     * 拿不到浏览器自动补的 {@code Last-Event-ID} 头，所以它自己把上次见到的 id 放进查询参数，
     * 服务端两种来源都认。</p>
     *
     * @param id    帧序号（从 1 开始）
     * @param event 事件名
     * @param data  数据
     * @return 完整帧，以 id 行开头、空行结尾
     */
    static String sseFrame(long id, String event, String data) {
        return "id: " + id + "\n" + sseFrame(event, data);
    }

    /**
     * 发布一帧给所有订阅者，并留在回放窗口里。
     *
     * <p>没有人订阅时也要入缓冲——重连的正是在"没有订阅者"的这段时间里发生的，
     * 不入缓冲就没有可回放的东西。代价是每帧多拼一次字符串，与持久化/上报相比可以忽略。</p>
     *
     * @param event 事件名
     * @param data  数据
     */
    private void publish(String event, String data) {
        String body = sseFrame(event, data);
        synchronized (this.frameLock) {
            long id = ++this.frameSeq;
            String frame = "id: " + id + "\n" + body;

            this.replayBuffer.addLast(new BufferedFrame(id, frame));
            this.replayBytes += frame.length();
            while (this.replayBuffer.size() > SSE_REPLAY_FRAMES || this.replayBytes > SSE_REPLAY_BYTES) {
                BufferedFrame dropped = this.replayBuffer.removeFirst();
                this.replayBytes -= dropped.frame().length();
            }

            for (Subscriber subscriber : this.subscribers) {
                subscriber.enqueue(frame);
            }
        }
    }

    /**
     * 把一条报文事件推给所有 SSE 订阅者，并留在回放窗口里。
     *
     * <p>订阅者队列满了就丢最旧的一帧：界面宁可缺几条，也不能把内存拖爆或阻塞会话。
     * </p>
     */
    void broadcast(MessageEvent event) {
        publish("message",
                "{\"seq\":" + event.seq() + ",\"sessionId\":\"" + json(event.sessionId()) + "\""
                + ",\"hostId\":\"" + json(event.hostId()) + "\""
                + ",\"perspective\":\"" + json(event.perspective()) + "\""
                + ",\"direction\":\"" + json(event.direction()) + "\""
                + ",\"stream\":" + event.stream()
                + ",\"function\":" + event.function()
                + ",\"wbit\":" + event.wbit()
                + ",\"body\":\"" + json(event.body()) + "\""
                + ",\"at\":" + event.atMillis()
                + "}");
    }


    /** 把一条状态通知推给所有订阅者;队列满同样丢最旧。 */
    void broadcastNotice(com.shimizukenta.secssim.app.event.NoticeEvent event) {
        /* payload 是 JSON 文本：只有合法对象才拆外层花括号与身份/at 合并；
           非对象（数组/字符串/数字等）整体放进 payload 字段，避免 substring 产出非法帧。 */
        String payload = event.payload() == null ? "" : event.payload().trim();
        /* 顶层 sessionId 只进会话域帧（见 sessionScoped）：其余三类身份在 payload 里，
           顶层只留 at——host-link 曾把 hostId 装进 sessionId（审计 P2-1），
           帧说谎的代价是按 sessionId 过滤通知的代码迟早误命中。 */
        String head = sessionScoped(event.type())
                ? "{\"sessionId\":\"" + json(event.sourceId()) + "\",\"at\":" + event.atMillis()
                : "{\"at\":" + event.atMillis();
        String merged;
        /* 只有“没有载荷”与空对象两种可以丢掉 payload：`[]` 是合法数组，
           按长度 ≤2 判空会把它当空对象，前端就永远看不到这个通知的内容 */
        if (payload.isEmpty() || payload.equals("{}")) {
            merged = head + "}";
        } else if (payload.startsWith("{") && payload.endsWith("}") && isJsonObject(payload)) {
            /* 首尾字符只是快筛：真正拆壳前用 JsonHub 校验是合法对象（评审 P3-2），
               畸形 payload 走下面的通用分支，不会拼出非法 JSON 帧 */
            merged = head + "," + payload.substring(1);
        } else {
            merged = head + ",\"payload\":" + payload + "}";
        }

        publish(event.type(), merged);
    }

    /**
     * 通知帧顶层是否写 sessionId：只有会话域事件（s6f11 / alarm / session / device-link）。
     *
     * <p>wire 契约：host-link / config-changed / plan-fired 的身份本来就在 payload 里
     * （hostId / name / deviceId），顶层不带 sessionId、也不新增别的身份字段。
     * 过去这三类把 hostId、配置名、设备 id 塞进 sessionId 字段（审计 2026-11-18 P2-1），
     * 帧类型上承诺的"会话 id"于是装了三种别的东西——消费方已经不信任这个字段
     * （host-link 分支改读 payload 的 hostId），唯一还信它的报警过滤也只是
     * 碰巧没踩坑。</p>
     */
    private static boolean sessionScoped(String type) {
        return switch (type == null ? "" : type) {
            case NoticeEvent.S6F11, NoticeEvent.ALARM, NoticeEvent.SESSION, NoticeEvent.DEVICE_LINK -> true;
            default -> false;
        };
    }


    /**
     * 把某个账号的未消费票据压到 {@code keepAtMost} 张以内（淘汰最旧的）。
     *
     * @param principal  账号
     * @param keepAtMost 保留张数
     */
    private void evictOldestTicketOf(AccessControl.Principal principal, int keepAtMost) {
        List<Map.Entry<String, Ticket>> mine = new ArrayList<>();
        for (Map.Entry<String, Ticket> entry : this.tickets.entrySet()) {
            if (entry.getValue().principal().name().equals(principal.name())) {
                mine.add(entry);
            }
        }

        int excess = mine.size() - keepAtMost;
        if (excess <= 0) {
            return;
        }

        mine.sort(Comparator.comparingLong(entry -> entry.getValue().expiresAtMs()));
        for (int i = 0; i < excess; i++) {
            this.tickets.remove(mine.get(i).getKey());
        }
    }


    /** 生成票据：32 字节随机数的十六进制。 */
    private static String newTicket() {
        byte[] bytes = new byte[32];
        TICKET_RANDOM.nextBytes(bytes);
        return java.util.HexFormat.of().formatHex(bytes);
    }


    /** 消费票据：原子移除 + 过期校验，保证只能用一次。 */
    private Ticket consumeTicket(String ticket) {
        if (ticket == null || ticket.isEmpty()) {
            return null;
        }
        Ticket value = this.tickets.remove(ticket);
        return value != null && value.expiresAtMs() >= System.currentTimeMillis() ? value : null;
    }


    /**
     * 读客户端带回来的"最后收到的一帧序号"。
     *
     * <p>两种来源：浏览器原生重连会带 {@code Last-Event-ID} 头；我们前端每次换票新建
     * {@code EventSource}，不会自动带这个头，所以把序号放进查询参数 {@code lastEventId}。</p>
     *
     * @param ex 请求
     * @return 原始字符串；没有则 null
     */
    private static String lastEventIdOf(HttpExchange ex) {
        String header = ex.getRequestHeaders().getFirst("Last-Event-ID");
        if (header != null && !header.isBlank()) {
            return header.trim();
        }
        Map<String, String> query = parseQuery(ex.getRequestURI().getQuery());
        String value = query.get("lastEventId");
        return value == null || value.isBlank() ? null : value.trim();
    }

    /**
     * 把 {@code since} 之后的帧补进订阅者队列。
     *
     * <p>调用方必须持有 {@link #frameLock}：补发与登记订阅者要在同一个临界区里，
     * 否则登记前一瞬发出的帧会被漏掉。窗口覆盖不到时先发一帧 {@code gap}，
     * 让界面知道该走历史接口全量补拉，而不是以为"中间本来就没有报文"。</p>
     *
     * @param subscriber 新订阅者
     * @param lastEventId 客户端最后收到的帧序号（原样字符串）
     */
    private void replay(Subscriber subscriber, String lastEventId) {
        Long since = parseFrameId(lastEventId);
        if (since == null) {
            /* 首次连接：没有断档可补 */
            return;
        }

        long oldest = this.replayBuffer.isEmpty() ? this.frameSeq + 1L : this.replayBuffer.peekFirst().id();
        if (since < oldest - 1L) {
            subscriber.enqueue(sseFrame("gap", "{\"lostFrom\":" + (since + 1L)
                    + ",\"lostTo\":" + (oldest - 1L) + "}"));
        }
        for (BufferedFrame buffered : this.replayBuffer) {
            if (buffered.id() > since) {
                subscriber.enqueue(buffered.frame());
            }
        }
    }

    /** 解析帧序号：非法值当作"没带"（不能因为客户端塞了脏参数就 500）。 */
    private static Long parseFrameId(String raw) {
        if (raw == null || raw.isEmpty()) {
            return null;
        }
        try {
            long value = Long.parseLong(raw);
            return value >= 0L ? value : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }


    private void streamEvents(HttpExchange ex) {
        OutputStream out;
        try {
            ex.getResponseHeaders().add("Content-Type", "text/event-stream; charset=utf-8");
            ex.getResponseHeaders().add("Cache-Control", "no-cache");
            ex.getResponseHeaders().add("X-Accel-Buffering", "no");
            ex.sendResponseHeaders(200, 0);

            /*
             * 头发出去不等于客户端能收到：com.sun.net.httpserver 会缓冲，
             * 不主动 flush 的话要等到第一帧（心跳/报文）才会真正上线。
             * 先发一个 SSE 注释帧把通道打开。
             */
            out = ex.getResponseBody();
            out.write(": connected\n\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (IOException e) {
            ex.close();
            return;
        }

        Instant deadline = Instant.now().plus(SSE_MAX_LIFETIME);
        Subscriber subscriber = new Subscriber(ex, this.droppedFrames);
        String lastEventId = lastEventIdOf(ex);
        synchronized (this.frameLock) {
            replay(subscriber, lastEventId);
            this.subscribers.add(subscriber);
        }

        try (out) {
            while (Instant.now().isBefore(deadline) && !subscriber.isClosed()) {
                String frame;
                try {
                    frame = subscriber.poll(SSE_HEARTBEAT.toMillis());
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }

                if (frame == null) {
                    frame = "event: heartbeat\ndata: " + System.currentTimeMillis() + "\n\n";
                }

                out.write(frame.getBytes(StandardCharsets.UTF_8));
                out.flush();
                subscriber.touch();
            }
        } catch (IOException clientGone) {
            /* 客户端断开是常态，静默退出 */
        } finally {
            subscriber.markClosed();
            this.subscribers.remove(subscriber);
        }
    }

    static final class Subscriber {

        private final BlockingQueue<String> queue = new LinkedBlockingQueue<>(SSE_QUEUE_FRAMES);
        private final HttpExchange exchange;
        /** 共享的丢帧计数：订阅者被移除后它的贡献仍要留在指标里。 */
        private final java.util.concurrent.atomic.AtomicLong droppedFrames;
        private volatile long lastProgressAt = System.currentTimeMillis();
        private volatile boolean closed;

        Subscriber(HttpExchange exchange, java.util.concurrent.atomic.AtomicLong droppedFrames) {
            this.exchange = exchange;
            this.droppedFrames = droppedFrames;
        }

        synchronized void enqueue(String frame) {
            if (this.closed) {
                return;
            }
            if (!this.queue.offer(frame)) {
                this.queue.poll();
                this.queue.offer(frame);
                this.droppedFrames.incrementAndGet();
            }
        }

        /** 待发帧数（运维指标用；只是快照，不保证立刻写出去）。 */
        int queuedFrames() {
            return this.queue.size();
        }

        String poll(long timeoutMs) throws InterruptedException {
            return this.queue.poll(timeoutMs, TimeUnit.MILLISECONDS);
        }

        void touch() {
            this.lastProgressAt = System.currentTimeMillis();
        }

        boolean isStalled(long now, long timeoutMs) {
            return !this.closed && now - this.lastProgressAt > timeoutMs;
        }

        boolean isClosed() {
            return this.closed;
        }

        void markClosed() {
            this.closed = true;
        }

        /**
         * 强制断开。
         *
         * <p>{@code exchange.close()} 在写线程被 TCP 卡住时可能也会阻塞，
         * 所以放到别的线程里做，不能拖住看门狗。执行器是固定大小的共享池，
         * 不随连接数增长。</p>
         */
        void abort() {
            if (this.closed) {
                return;
            }
            this.closed = true;

            try {
                ABORT_EXECUTOR.execute(() -> {
                    try {
                        this.exchange.close();
                    } catch (RuntimeException ignored) {
                        /* 关闭失败不影响清理 */
                    }
                });
            } catch (RejectedExecutionException e) {
                /* 执行器已关（停机阶段）：同步关一次，尽力而为 */
                try {
                    this.exchange.close();
                } catch (RuntimeException ignored) {
                    /* 同上 */
                }
            }
        }
    }

    private record Ticket(long expiresAtMs, AccessControl.Principal principal) {
    }

    /**
     * 回放缓冲里的一帧。
     *
     * @param id    帧序号
     * @param frame 完整帧文本（含 {@code id:} 行与结尾空行）
     */
    private record BufferedFrame(long id, String frame) {
    }

    /** 启动看门狗：巡检写停滞的连接。 */
    void startWatchdog(long tickMs) {
        this.watchdog.scheduleWithFixedDelay(this::sweepStalledStreams, tickMs, tickMs, TimeUnit.MILLISECONDS);
    }

    /** 当前活跃的 SSE 连接数（测试与诊断用）。 */
    int activeStreams() {
        return this.subscribers.size();
    }

    /** 所有订阅者待发帧的总数（运维指标用）。 */
    int queuedFrames() {
        int total = 0;
        for (Subscriber subscriber : this.subscribers) {
            total += subscriber.queuedFrames();
        }
        return total;
    }

    /** 因队列满被丢掉的帧累计数（运维指标用）。 */
    long droppedFrames() {
        return this.droppedFrames.get();
    }

    /** 关闭 SSE 相关资源。 */
    void shutdown() {
        this.watchdog.shutdownNow();
        this.sseExecutor.shutdownNow();
    }
}
