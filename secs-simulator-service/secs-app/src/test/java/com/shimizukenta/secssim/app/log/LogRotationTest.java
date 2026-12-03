package com.shimizukenta.secssim.app.log;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * P0-4：日志轮转失败后不得逐行重试。
 *
 * <p>轮转失败时原文件还在、大小照旧，"超过上限"这个条件每写一行都成立，于是每行
 * 都要重试一次完整的轮转（关句柄 + 2×KEEP_ROTATED 次 move + 重开句柄），而这一切
 * 都发生在全局类锁里：事件心跳被一起拖住，现场表现是"日志一多整个进程就卡住"。</p>
 *
 * <p>现在失败一次就熔断：原因只报一次，日志继续追加到当前文件。</p>
 */
class LogRotationTest {

    @TempDir
    Path dir;

    @AfterEach
    void tearDown() {
        Log.reset();
        Log.maxBytes(8L * 1024L * 1024L);
        Log.failRotateForTest(false);
    }

    @Test
    @DisplayName("a failed rotation is not retried for every following line")
    void failedRotationIsNotRetriedPerLine() throws Exception {
        Log.failRotateForTest(true);

        Log.toFile(this.dir.resolve("app.log"));
        Log.maxBytes(256L);

        /* 写到超过上限：必然触发一次轮转尝试 */
        for (int i = 0; i < 40; i++) {
            Log.info("first-" + i + " padding padding padding padding padding");
        }
        assertTrue(Log.awaitFileQueueDrained(10_000L), "写盘线程必须把队列写空");

        long attempts = Log.rotateAttempts();
        assertTrue(attempts >= 1L, "必须真的尝试过轮转，否则这个用例没有意义");

        /* 再写很多行：轮转尝试次数不得再涨 */
        for (int i = 0; i < 200; i++) {
            Log.info("second-" + i + " padding padding padding padding padding");
        }
        assertTrue(Log.awaitFileQueueDrained(10_000L), "写盘线程必须把队列写空");

        assertEquals(attempts, Log.rotateAttempts(),
                "轮转失败后不得逐行重试：每行一次完整的 move + 重开句柄会把事件线程一起拖死");
    }



    @Test
    @DisplayName("logging keeps working after a failed rotation")
    void loggingKeepsWorkingAfterAFailedRotation() throws Exception {
        Log.failRotateForTest(true);

        Path logFile = this.dir.resolve("app.log");
        Log.toFile(logFile);
        Log.maxBytes(256L);

        for (int i = 0; i < 60; i++) {
            Log.info("line-" + i + " padding padding padding padding padding");
        }
        assertTrue(Log.awaitFileQueueDrained(10_000L));

        String content = Files.readString(logFile);
        assertTrue(content.contains("line-0 "), "轮转失败后日志必须继续追加到当前文件");
        assertTrue(content.contains("line-59 "), "轮转失败后日志必须继续追加到当前文件");
    }
}
