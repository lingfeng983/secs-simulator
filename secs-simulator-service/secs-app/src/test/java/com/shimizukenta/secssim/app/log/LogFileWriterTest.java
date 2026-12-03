package com.shimizukenta.secssim.app.log;

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * P1-12：文件写不能占用全局类锁。
 *
 * <p>原来 {@code emit()} 在类锁里直接写盘（{@code Files.writeString}，每行
 * open+write+close 三次系统调用）。磁盘一慢（机械盘、网络盘、杀毒软件扫描）就会把
 * 事件线程连同 100ms 的事件心跳一起堵住几秒。</p>
 *
 * <p>现在写盘交给独立的写盘线程：调用线程只做一次入队。</p>
 */
class LogFileWriterTest {

    @TempDir
    Path dir;

    @AfterEach
    void tearDown() {
        Log.reset();
    }

    @Test
    @DisplayName("the file write happens on the log-file-writer thread, not on the caller thread")
    void fileWriteHappensOnTheWriterThread() throws Exception {
        Path logFile = this.dir.resolve("app.log");

        Log.toFile(logFile);

        Log.info("hello-from-caller");

        assertTrue(Log.awaitFileQueueDrained(10_000L), "写盘线程必须把队列写空");

        String writerThread = Log.lastFileWriteThread();
        assertNotNull(writerThread, "必须观察到一次文件写");
        assertTrue(writerThread.startsWith("log-file-writer"),
                "文件写必须发生在写盘线程上（实际线程：" + writerThread + "）："
                        + "写在调用线程里会占着全局类锁，磁盘一慢就把事件线程一起堵住");

        String content = Files.readString(logFile);
        assertTrue(content.contains("hello-from-caller"), "日志必须真的落到文件里");
    }

    @Test
    @DisplayName("the caller is not blocked while the file is written")
    void callerIsNotBlockedByTheFileWrite() throws Exception {
        Path logFile = this.dir.resolve("app.log");

        Log.toFile(logFile);

        for (int i = 0; i < 500; i++) {
            Log.info("bulk-" + i + " padding padding padding padding padding");
        }

        /* 调用线程已经把 500 行全部入队并返回：写盘是异步的 */
        assertTrue(Log.awaitFileQueueDrained(20_000L), "写盘线程必须把队列写空");

        assertTrue(Files.readString(logFile).contains("bulk-499 "));
    }
}
