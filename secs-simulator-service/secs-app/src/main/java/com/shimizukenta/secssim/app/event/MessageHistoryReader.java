package com.shimizukenta.secssim.app.event;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import com.shimizukenta.jsonhub.JsonHub;

/**
 * 按对象回读磁盘上的详细报文日志。
 *
 * <p>内存环（{@link MessageLog} 的 {@code recent}）只有最近几千条，现场要查
 * 「昨天下午这台设备到底收了什么」只能翻文件。这里把
 * {@code logs/devices/<id>.jsonl} 与 {@code logs/hosts/<id>.jsonl}（含轮转出来的
 * {@code .1}…{@code .N}）按时间倒序扫描，支持时间+序号游标翻页。</p>
 *
 * <p><b>从文件尾部读，不整文件加载</b>：先读末尾 256 KiB，不够再按 4 倍放大窗口，
 * 直到凑够 {@code limit} 条或读完整份文件。这样「看最近 200 条」只碰磁盘尾部，
 * 16 MiB 的文件也不会每次翻页都全量解析。</p>
 */
final class MessageHistoryReader {

    /** 第一次尝试读取的尾部字节数。 */
    private static final long TAIL_START_BYTES = 256L * 1024L;

    /** 扫描放大倍数。 */
    private static final int TAIL_GROWTH = 4;

    /**
     * 扫描结果。
     *
     * @param messages 命中的记录，按时间正序（旧 → 新）
     * @param hasMore  是否还有更早的命中记录没返回
     */
    record Result(List<MessageEvent> messages, boolean hasMore) {
    }

    private MessageHistoryReader() {
    }

    /**
     * 扫描某个对象的日志文件。
     *
     * @param dir       拆分日志目录（devices/ 或 hosts/）
     * @param id        已做文件名安全化的对象 id
     * @param direction {@code in} / {@code out}；空串表示全部
     * @param beforeMs  时间游标；0 表示不限
     * @param beforeSeq 同毫秒内的序号游标；0 表示不限
     * @param stream    只取这个 Stream；null 表示全部
     * @param function  只取这个 Function；null 表示全部
     * @param limit     最多返回条数
     * @return 命中记录（时间正序）与「是否还有更早的」
     */
    static Result read(Path dir, String id, String direction, long beforeMs, long beforeSeq,
                       Integer stream, Integer function, int limit) {
        int wanted = Math.max(1, limit);
        Filter filter = new Filter(direction, beforeMs, beforeSeq, stream, function);
        List<MessageEvent> newestFirst = new ArrayList<>(Math.min(wanted, 512));
        boolean hasMore = false;

        Path base = dir.resolve(id + ".jsonl");
        /* 当前文件最新，.1 次之，.N 最旧：翻旧账要按这个顺序接 */
        for (int i = 0; i <= MessageLog.KEEP_ROTATED; i++) {
            int need = wanted - newestFirst.size();
            if (need <= 0) {
                break;
            }
            Path file = i == 0 ? base : base.resolveSibling(base.getFileName() + "." + i);
            hasMore = scan(file, filter, need, newestFirst);
            if (hasMore) {
                break;
            }
        }

        List<MessageEvent> chronological = new ArrayList<>(newestFirst);
        Collections.reverse(chronological);
        return new Result(List.copyOf(chronological), hasMore);
    }

    /**
     * 扫一份文件，把命中的记录（新 → 旧）追加到 {@code out}。
     *
     * @return 命中的记录比 {@code need} 还多时返回 {@code true}（即还有更早的）
     */
    private static boolean scan(Path file, Filter filter, int need, List<MessageEvent> out) {
        if (!Files.isRegularFile(file)) {
            return false;
        }
        long size;
        try {
            size = Files.size(file);
        } catch (IOException e) {
            return false;
        }
        if (size <= 0L) {
            return false;
        }

        long window = Math.min(size, TAIL_START_BYTES);
        while (true) {
            byte[] bytes = readTail(file, window);
            if (bytes == null) {
                return false;
            }
            /* 从中间开始读时，窗口开头那一段大概率是半截行：跳到第一个换行之后 */
            int start = 0;
            if (window < size) {
                int nl = indexOfNewline(bytes);
                if (nl < 0) {
                    start = bytes.length;
                } else {
                    start = nl + 1;
                }
            }

            List<MessageEvent> found = new ArrayList<>();
            boolean more = false;
            int lineEnd = bytes.length;
            for (int i = bytes.length - 1; i >= start && !more; i--) {
                if (bytes[i] != '\n') {
                    continue;
                }
                if (i + 1 < lineEnd) {
                    more = collect(bytes, i + 1, lineEnd, filter, need, found);
                }
                lineEnd = i;
            }
            if (!more && lineEnd > start) {
                more = collect(bytes, start, lineEnd, filter, need, found);
            }

            if (more || window >= size) {
                out.addAll(found.subList(0, Math.min(found.size(), need)));
                return more;
            }
            /* 窗口里凑不够 need 条（或刚好凑够但不知道更早还有没有）：
               放大窗口重扫，直到覆盖整份文件 */
            window = Math.min(size, window * TAIL_GROWTH);
        }
    }

    /**
     * 解析一行并按条件收集；多收一条（{@code need + 1}）就说明还有更早的。
     *
     * @return 已收满 {@code need + 1} 条时返回 {@code true}
     */
    private static boolean collect(byte[] bytes, int from, int to, Filter filter,
                                   int need, List<MessageEvent> found) {
        MessageEvent event = parseLine(bytes, from, to);
        if (event == null || !filter.accept(event)) {
            return false;
        }
        found.add(event);
        return found.size() > need;
    }

    private static byte[] readTail(Path file, long window) {
        try (FileChannel channel = FileChannel.open(file, StandardOpenOption.READ)) {
            long size = channel.size();
            long start = Math.max(0L, size - window);
            int length = (int) (size - start);
            byte[] bytes = new byte[length];
            ByteBuffer buffer = ByteBuffer.wrap(bytes);
            long position = start;
            while (buffer.hasRemaining()) {
                int read = channel.read(buffer, position);
                if (read < 0) {
                    break;
                }
                position += read;
            }
            return bytes;
        } catch (IOException e) {
            return null;
        }
    }

    private static int indexOfNewline(byte[] bytes) {
        for (int i = 0; i < bytes.length; i++) {
            if (bytes[i] == '\n') {
                return i;
            }
        }
        return -1;
    }

    /**
     * 解析一行；坏行（半截行、人工改坏、方向非法）返回 {@code null}。
     */
    private static MessageEvent parseLine(byte[] bytes, int from, int to) {
        if (to <= from) {
            return null;
        }
        String line = new String(bytes, from, to - from, StandardCharsets.UTF_8).trim();
        if (line.isEmpty()) {
            return null;
        }
        try {
            JsonHub root = JsonHub.fromJson(line);
            long seq = root.get("seq") == null ? 0L : root.get("seq").longValue();
            String sessionId = root.get("sessionId").optionalString().orElse("");
            JsonHub hostNode = root.get("hostId");
            String hostId = hostNode == null ? "" : hostNode.optionalString().orElse("");
            String direction = root.get("direction").optionalString().orElse("");
            String body = root.get("body").optionalString().orElse("");
            int stream = root.get("stream").intValue();
            int function = root.get("function").intValue();
            boolean wbit = root.get("wbit").booleanValue();
            long at = root.get("at").longValue();
            String perspective = root.get("perspective") == null
                    ? null : root.get("perspective").optionalString().orElse(null);
            if (!"in".equals(direction) && !"out".equals(direction)) {
                return null;
            }
            return new MessageEvent(seq, sessionId, hostId, direction, stream, function, wbit,
                    body, at, perspective);
        } catch (RuntimeException e) {
            /* 日志文件允许被人工编辑，一条坏行不该让整页历史不可用 */
            return null;
        }
    }

    /** 过滤条件。 */
    private record Filter(String direction, long beforeMs, long beforeSeq,
                          Integer stream, Integer function) {

        boolean accept(MessageEvent event) {
            if (!this.direction.isEmpty() && !this.direction.equals(event.direction())) {
                return false;
            }
            if (this.stream != null && this.stream.intValue() != event.stream()) {
                return false;
            }
            if (this.function != null && this.function.intValue() != event.function()) {
                return false;
            }
            if (this.beforeMs <= 0L) {
                return true;
            }
            if (event.atMillis() < this.beforeMs) {
                return true;
            }
            /* 同一毫秒里可能有多条：靠 seq 再切一刀，否则翻页会漏掉同刻的记录 */
            return event.atMillis() == this.beforeMs
                    && this.beforeSeq > 0L
                    && event.seq() < this.beforeSeq;
        }
    }
}
