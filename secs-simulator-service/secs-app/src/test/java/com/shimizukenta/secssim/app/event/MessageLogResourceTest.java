package com.shimizukenta.secssim.app.event;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * P1-44 / P1-45：报文日志的资源与并发。
 *
 * <ul>
 * <li>P1-44：写线程没在 2 秒内结束时，{@code close()} 必须把主文件与拆分文件的句柄
 * 一起关掉——否则一次关闭就漏掉最多 65 个文件句柄，进程反复重启一路涨到上限，
 * 而且这些句柄谁也释放不了。</li>
 * <li>P1-45：最近历史是 ArrayDeque，{@code append} 与查询并发时必须互斥，否则
 * {@code addLast/removeFirst} 与遍历撞上会抛 ConcurrentModificationException，
 * 或者把内部结构写坏（历史列表直接空掉/重复）。</li>
 * </ul>
 */
class MessageLogResourceTest {

    @TempDir
    Path workDir;

    private static MessageEvent event(long seq) {
        return new MessageEvent(seq, "session-1", "", "in", 1, 1, false, "{}", 1_000L,
                MessageEvent.PERSPECTIVE_DEVICE);
    }

    /** 统计 JSONL 行数。 */
    private static int countLines(String jsonl) {
        if (jsonl == null || jsonl.isBlank()) {
            return 0;
        }
        int count = 0;
        for (String line : jsonl.split("\n")) {
            if (!line.isBlank()) {
                count++;
            }
        }
        return count;
    }

    @Test
    @DisplayName("close() releases every file handle so the log files can be deleted")
    void closeReleasesEveryFileHandle() throws Exception {
        MessageLog log = MessageLog.open(this.workDir, 100);

        for (int i = 0; i < 50; i++) {
            log.append(event(i));
        }

        log.close();

        /* Windows 上文件被打开时删不掉：删得掉就说明句柄都关了 */
        Path logs = this.workDir.resolve("logs");
        try (var walk = Files.walk(logs)) {
            List<Path> files = walk.filter(Files::isRegularFile).toList();
            assertTrue(!files.isEmpty(), "必须有日志文件被写出来");
            for (Path each : files) {
                Files.deleteIfExists(each);
            }
        }
    }

    @Test
    @DisplayName("close() is idempotent and does not throw")
    void closeIsIdempotent() throws Exception {
        MessageLog log = MessageLog.open(this.workDir, 100);
        log.append(event(1L));

        log.close();
        log.close();
    }

    @Test
    @DisplayName("concurrent append and query do not corrupt the recent history")
    void concurrentAppendAndQueryDoNotCorruptHistory() throws Exception {
        final int capacity = 200;
        MessageLog log = MessageLog.open(this.workDir, capacity);

        final CountDownLatch start = new CountDownLatch(1);
        final AtomicReference<Throwable> failure = new AtomicReference<>();

        Thread writer = new Thread(() -> {
            try {
                start.await();
                for (int i = 0; i < 5_000; i++) {
                    log.append(event(i));
                }
            }
            catch (Throwable t) {
                failure.compareAndSet(null, t);
            }
        });

        Thread reader = new Thread(() -> {
            try {
                start.await();
                for (int i = 0; i < 5_000; i++) {
                    log.recentJsonl(100, null, null, 0L, null, null);
                }
            }
            catch (Throwable t) {
                failure.compareAndSet(null, t);
            }
        });

        writer.start();
        reader.start();
        start.countDown();

        writer.join(60_000L);
        reader.join(60_000L);

        log.close();

        assertTrue(failure.get() == null,
                () -> "并发追加与查询不得抛异常：" + failure.get());

        final int size = countLines(log.recentJsonl(1_000, null, null, 0L, null, null));
        assertTrue(size <= capacity,
                "最近历史不得超过容量：" + size + " > " + capacity);
    }

    @Test
    @DisplayName("the recent history keeps the newest entries")
    void recentHistoryKeepsTheNewestEntries() throws IOException {
        MessageLog log = MessageLog.open(this.workDir, 10);

        for (int i = 0; i < 40; i++) {
            log.append(event(i));
        }

        int size = countLines(log.recentJsonl(1_000, null, null, 0L, null, null));
        assertEquals(10, size, "最近历史只保留最近 capacity 条");

        log.close();
    }
}
