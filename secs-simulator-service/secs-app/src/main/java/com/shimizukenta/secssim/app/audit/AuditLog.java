package com.shimizukenta.secssim.app.audit;

import java.io.BufferedWriter;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;
import com.shimizukenta.secssim.app.log.Log;

/**
 * 审计日志：谁在什么时候对哪个对象做了什么。
 *
 * <p>与报文日志分开：报文是协议证据，审计是操作证据。两者生命周期、
 * 保留策略和访问权限都不同，混在一个文件里会让"谁改了配置"这种问题
 * 需要在一堆 S6F11 里翻半天。</p>
 *
 * <p>写入失败不影响业务操作：审计是旁路，不是事务的一部分。</p>
 */
public final class AuditLog implements AutoCloseable {

    private static final Log.Facade LOG = Log.of(AuditLog.class);

    /** 内存中保留的最近条数，也是 HTTP 审计接口的默认上限。 */
    public static final int DEFAULT_RECENT = 1_000;

    /** 单个审计文件上限；可用 {@code -Dsecssim.audit.maxBytes} 覆盖（测试用）。 */
    private static final long DEFAULT_MAX_BYTES = 8L * 1024L * 1024L;

    /** 默认保留的历史份数（audit.jsonl.1 … .N）；可用 {@code -Dsecssim.audit.keepRotated} 覆盖。 */
    private static final int DEFAULT_KEEP_ROTATED = 3;

    /** 轮转失败后，文件再涨这么多字节才重试一次（同 P0-4 的教训）。 */
    private static final long ROTATE_RETRY_GROWTH = 1024L * 1024L;

    /** 测试用：让轮转必然失败。 */
    private static final java.util.concurrent.atomic.AtomicBoolean ROTATE_FAILS =
            new java.util.concurrent.atomic.AtomicBoolean();

    /** 轮转尝试次数（测试用）。 */
    private static final java.util.concurrent.atomic.AtomicLong ROTATE_ATTEMPTS =
            new java.util.concurrent.atomic.AtomicLong();

    /** 重启时最多从文件尾部读这么多字节（与报文日志一致）。 */
    private static final long MAX_TAIL_BYTES = 4L * 1024L * 1024L;

    private final Path file;
    private final long maxBytes;
    private final int keepRotated;
    private BufferedWriter writer;
    private long bytes;
    /**
     * 下一次允许尝试轮转的字节数。
     *
     * <p>轮转失败时原文件还在、大小照旧，"超过上限"每条记录都成立；不设闸门
     * 就会每条审计都做一次「关句柄 + 2×N 次 move + 重开句柄」，而 record() 是在
     * HTTP 线程的 synchronized 里——现场表现是"日志一大，审计接口和写操作一起卡"。</p>
     */
    private long rotateRetryAt;
    private final int capacity;
    private final Deque<Entry> recent = new ArrayDeque<>();
    private boolean writeFailed;

    /**
     * 打开（或创建）审计日志。
     *
     * @param workDir 工作目录；日志写到 {@code workDir/logs/audit.jsonl}
     * @return 已加载最近历史的审计日志
     * @throws IOException 目录或文件创建失败
     */
    public static AuditLog open(Path workDir) throws IOException {
        return open(workDir, DEFAULT_RECENT);
    }

    /**
     * 打开（或创建）审计日志,内存保留条数可配。
     *
     * @param workDir 工作目录；日志写到 {@code workDir/logs/audit.jsonl}
     * @param recent  内存里保留的最近条数(HTTP 审计接口的回看窗口)
     * @return 已加载最近历史的审计日志
     * @throws IOException 目录或文件创建失败
     */
    public static AuditLog open(Path workDir, int recent) throws IOException {
        Path dir = workDir.resolve("logs");
        Files.createDirectories(dir);
        AuditLog log = new AuditLog(dir.resolve("audit.jsonl"), Math.max(1, recent));
        log.loadRecent();
        return log;
    }

    private AuditLog(Path file, int capacity) throws IOException {
        this.file = file;
        this.capacity = capacity;
        this.maxBytes = Math.max(1L, Long.getLong("secssim.audit.maxBytes", DEFAULT_MAX_BYTES));
        this.keepRotated = Math.max(1,
                Integer.getInteger("secssim.audit.keepRotated", DEFAULT_KEEP_ROTATED));
        this.writer = Files.newBufferedWriter(file, StandardCharsets.UTF_8,
                StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        this.bytes = Files.exists(file) ? Files.size(file) : 0L;
    }

    /**
     * 测试钩子：让轮转失败。
     *
     * @param value {@code true} 表示强制失败
     */
    static void failRotateForTest(boolean value) {
        ROTATE_FAILS.set(value);
    }

    /** 轮转尝试次数（测试用）。 */
    static long rotateAttempts() {
        return ROTATE_ATTEMPTS.get();
    }

    /**
     * 追加一条审计记录。
     *
     * @param actor  操作者
     * @param role   角色
     * @param action 动作
     * @param target 目标
     * @param detail 细节
     */
    public synchronized void record(String actor, String role, String action, String target, String detail) {
        Entry entry = new Entry(System.currentTimeMillis(),
                actor == null ? "" : actor,
                role == null ? "" : role,
                action == null ? "" : action,
                target == null ? "" : target,
                detail == null ? "" : detail);
        addRecent(entry);
        try {
            String json = toJson(entry);
            /* 先轮转再写：停机前最后一条审计留在当前文件里，重启就能读到 */
            if ( this.bytes >= this.maxBytes && this.bytes >= this.rotateRetryAt ) {
                rotate();
            }
            this.writer.write(json);
            this.writer.newLine();
            this.writer.flush();
            /* 按 UTF-8 字节而不是字符数计：中文 detail 一个字符 3 字节，
               按 length() 记会让轮转阈值形同虚设（实际文件是 3 倍大）。 */
            this.bytes += json.getBytes(java.nio.charset.StandardCharsets.UTF_8).length + 1L;
            this.writeFailed = false;
        } catch (IOException e) {
            if (!this.writeFailed) {
                this.writeFailed = true;
                LOG.warn("写审计日志失败（后续仍继续运行）: {}", this.file, e);
            }
        }
    }

    /** 关闭当前文件并轮转；最旧的 .N 被覆盖。 */
    private void rotate() {
        ROTATE_ATTEMPTS.incrementAndGet();
        try {
            this.writer.close();
        } catch ( IOException ignore ) {
            /* 轮转路径：旧 writer 关失败不掩盖后续轮转；下一次写入会重新打开文件并暴露真实错误 */
        }

        try {
            if ( ROTATE_FAILS.get() ) {
                throw new IOException("rotate disabled for test");
            }
            for (int i = this.keepRotated - 1; i >= 1; --i) {
                Path from = this.file.resolveSibling(this.file.getFileName() + "." + i);
                Path to = this.file.resolveSibling(this.file.getFileName() + "." + (i + 1));
                if ( Files.exists(from) ) {
                    Files.move(from, to, StandardCopyOption.REPLACE_EXISTING);
                }
            }
            Files.move(this.file, this.file.resolveSibling(this.file.getFileName() + ".1"),
                    StandardCopyOption.REPLACE_EXISTING);
            this.writer = Files.newBufferedWriter(this.file, StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            this.bytes = 0L;
            this.rotateRetryAt = 0L;
        } catch ( IOException e ) {
            LOG.warn("审计日志轮转失败（继续追加，文件再涨一段后重试）: {}", this.file, e);
            /* 轮转失败后仍要有可写的 writer：重新打开失败也只能记录，不能抛出 */
            try {
                this.writer = Files.newBufferedWriter(this.file, StandardCharsets.UTF_8,
                        StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                this.bytes = Files.exists(this.file) ? Files.size(this.file) : 0L;
                /* 失败后先继续追加：等文件再涨一段才值得重试整个轮转 */
                this.rotateRetryAt = this.bytes + ROTATE_RETRY_GROWTH;
            } catch ( IOException ignored ) {
                /* 下次 record 会暴露 */
            }
        }
    }

    /**
     * 最近审计记录。
     *
     * @param limit 最多返回条数
     * @return JSON 文本
     */
    public synchronized String recentJson(int limit) {
        return this.recentJson(limit, "", "", 0L);
    }

    /**
     * 最近审计记录（带服务端过滤,支持 before 游标翻旧账）。
     *
     * @param limit  最多返回条数
     * @param action 只取这个动作;空串表示全部
     * @param actor  只取这个操作者;空串表示全部
     * @param beforeMs 只取时间早于该值的记录;0 表示不限制
     * @return JSON 文本
     */
    public synchronized String recentJson(int limit, String action, String actor, long beforeMs) {
        return this.recentJsonImpl(limit, action, actor, beforeMs);
    }

    /**
     * 最近审计记录（带服务端过滤）。
     *
     * <p>action/actor 为精确匹配,空串表示不过滤;过滤后的 total/truncated
     * 随响应带回,界面能区分"查不到"和"被 limit 截断"。</p>
     *
     * @param limit  最多返回条数
     * @param action 只取这个动作;空串表示全部
     * @param actor  只取这个操作者;空串表示全部
     * @return JSON 文本
     */
    private synchronized String recentJsonImpl(int limit, String action, String actor, long beforeMs) {
        int wanted = Math.max(1, limit);
        String actionFilter = action == null ? "" : action.trim();
        String actorFilter = actor == null ? "" : actor.trim();
        List<Entry> matches = new ArrayList<>();
        for (Entry entry : this.recent) {
            if (!actionFilter.isEmpty() && !actionFilter.equals(entry.action())) {
                continue;
            }
            if (!actorFilter.isEmpty() && !actorFilter.equals(entry.actor())) {
                continue;
            }
            if (beforeMs > 0L && entry.atMillis() >= beforeMs) {
                continue;
            }
            matches.add(entry);
        }
        int total = matches.size();
        List<Entry> selected = matches.size() > wanted
                ? matches.subList(matches.size() - wanted, matches.size())
                : matches;

        JsonHubBuilder b = JsonHub.getBuilder();
        List<JsonHub> entries = new ArrayList<>(selected.size());
        for (Entry entry : selected) {
            entries.add(b.object(
                    b.pair("at", entry.atMillis()),
                    b.pair("actor", entry.actor()),
                    b.pair("role", entry.role()),
                    b.pair("action", entry.action()),
                    b.pair("target", entry.target()),
                    b.pair("detail", entry.detail())));
        }
        return b.object(
                b.pair("audit", b.array(entries)),
                b.pair("limit", wanted),
                b.pair("total", total),
                b.pair("truncated", total > selected.size())).toJson();
    }

    /**
     * 日志文件位置。
     *
     * @return 文件
     */
    public Path file() {
        return this.file;
    }

    @Override
    public synchronized void close() {
        try {
            this.writer.close();
        } catch (IOException e) {
            LOG.error("关闭审计日志失败: {}", this.file, e);
        }
    }

    /**
     * 从文件尾部恢复最近历史。
     *
     * <p>只读最后 {@value #MAX_TAIL_BYTES} 字节：审计文件长期运行会到几十 MB，
     * 全量 {@code Files.lines} 会让启动变慢、内存峰值变高，而启动只需要"最近"。</p>
     */
    private void loadRecent() {
        try {
            long size = Files.size(this.file);
            if ( size <= 0L ) {
                return;
            }
            long start = Math.max(0L, size - MAX_TAIL_BYTES);
            int length = (int) (size - start);
            byte[] bytes = new byte[length];
            try ( FileChannel channel = FileChannel.open(this.file, StandardOpenOption.READ) ) {
                ByteBuffer buffer = ByteBuffer.wrap(bytes);
                long position = start;
                while ( buffer.hasRemaining() ) {
                    int read = channel.read(buffer, position);
                    if ( read < 0 ) {
                        break;
                    }
                    position += read;
                }
            }

            String text = new String(bytes, StandardCharsets.UTF_8);
            if ( start > 0L ) {
                /* 从中间开始读时第一行大概率是半截 */
                int newline = text.indexOf('\n');
                text = newline >= 0 ? text.substring(newline + 1) : "";
            }
            for ( String line : text.split("\n") ) {
                parse(line);
            }
        } catch (IOException | RuntimeException e) {
            LOG.warn("读取审计历史失败（继续运行）: {}", this.file, e);
        }
    }

    private void parse(String line) {
        if (line.isBlank()) {
            return;
        }
        try {
            JsonHub root = JsonHub.fromJson(line);
            addRecent(new Entry(
                    root.get("at").longValue(),
                    root.get("actor").optionalString().orElse(""),
                    root.get("role").optionalString().orElse(""),
                    root.get("action").optionalString().orElse(""),
                    root.get("target").optionalString().orElse(""),
                    root.get("detail").optionalString().orElse("")));
        } catch (RuntimeException e) {
            /* 人工编辑过审计文件时，一条坏行不该让整个历史不可用 */
        }
    }

    private void addRecent(Entry entry) {
        this.recent.addLast(entry);
        while (this.recent.size() > this.capacity) {
            this.recent.removeFirst();
        }
    }

    private static String toJson(Entry entry) {
        JsonHubBuilder b = JsonHub.getBuilder();
        return b.object(
                b.pair("at", entry.atMillis()),
                b.pair("actor", entry.actor()),
                b.pair("role", entry.role()),
                b.pair("action", entry.action()),
                b.pair("target", entry.target()),
                b.pair("detail", entry.detail())).toJson();
    }

    private record Entry(long atMillis, String actor, String role,
                         String action, String target, String detail) {
    }
}
