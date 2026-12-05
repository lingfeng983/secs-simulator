package com.shimizukenta.secssim.app.audit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.shimizukenta.jsonhub.JsonHub;

/** 审计日志：落盘、重启回读、限制条数与坏行容忍。 */
class AuditLogTest {

    @TempDir
    Path temp;

    @AfterEach
    void resetTestHooks() {
        AuditLog.failRotateForTest(false);
        System.clearProperty("secssim.audit.maxBytes");
    }

    @Test
    void writesAndReloadsAuditEntries() throws Exception {
        try (AuditLog log = AuditLog.open(this.temp)) {
            log.record("alice", "operator", "trigger-ceid", "line1", "ceid=2001 outcome=OK");
            log.record("bob", "admin", "config-save", "line1.json", "bytes=42");
        }

        Path file = this.temp.resolve("logs").resolve("audit.jsonl");
        assertEquals(2, Files.readString(file, StandardCharsets.UTF_8).lines().count());

        try (AuditLog log = AuditLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(log.recentJson(10));
            assertEquals(2, root.get("audit").length());
            assertEquals("alice", root.get("audit").get(0).get("actor").optionalString().orElse(""));
            assertEquals("trigger-ceid", root.get("audit").get(0).get("action").optionalString().orElse(""));
            assertEquals("line1", root.get("audit").get(0).get("target").optionalString().orElse(""));
            assertEquals("bob", root.get("audit").get(1).get("actor").optionalString().orElse(""));
            assertEquals("admin", root.get("audit").get(1).get("role").optionalString().orElse(""));
        }
    }

    @Test
    void returnsTheMostRecentEntriesWithinLimit() throws Exception {
        try (AuditLog log = AuditLog.open(this.temp)) {
            for (int i = 0; i < 5; i++) {
                log.record("u" + i, "operator", "act", "t" + i, "d" + i);
            }
        }

        try (AuditLog log = AuditLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(log.recentJson(2));
            assertEquals(2, root.get("audit").length());
            assertEquals("t3", root.get("audit").get(0).get("target").optionalString().orElse(""));
            assertEquals("t4", root.get("audit").get(1).get("target").optionalString().orElse(""));
        }
    }

    @Test
    void ignoresCorruptLines() throws Exception {
        Path dir = this.temp.resolve("logs");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("audit.jsonl"),
                "not json\n"
                        + "{\"at\":1,\"actor\":\"a\",\"role\":\"admin\","
                        + "\"action\":\"save\",\"target\":\"x\",\"detail\":\"ok\"}\n",
                StandardCharsets.UTF_8);

        try (AuditLog log = AuditLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(log.recentJson(10));
            assertEquals(1, root.get("audit").length());
            assertEquals("a", root.get("audit").get(0).get("actor").optionalString().orElse(""));
            assertTrue(root.get("audit").get(0).get("detail").optionalString().orElse("").contains("ok"));
        }
    }

    @Test
    void rotatesWhenFileExceedsConfiguredSize() throws Exception {
        System.setProperty("secssim.audit.maxBytes", "400");
        try (AuditLog log = AuditLog.open(this.temp)) {
            for (int i = 0; i < 40; i++) {
                log.record("u", "operator", "act-" + i, "t" + i, "detail-" + i + "-" + "x".repeat(20));
            }
        }

        Path dir = this.temp.resolve("logs");
        Path rotated = dir.resolve("audit.jsonl.1");
        assertTrue(Files.isRegularFile(rotated), "超过上限后必须轮转出 .1 文件");
        for (String line : Files.readAllLines(dir.resolve("audit.jsonl"), StandardCharsets.UTF_8)) {
            if (!line.isBlank()) {
                JsonHub.fromJson(line);
            }
        }
        try (AuditLog log = AuditLog.open(this.temp)) {
            assertTrue(log.recentJson(100).contains("\"detail\":\"detail-39-"), "轮转不丢最近记录");
        }
    }

    @Test
    void failedRotationIsNotRetriedForEveryEntry() throws Exception {
        System.setProperty("secssim.audit.maxBytes", "200");
        AuditLog.failRotateForTest(true);
        try (AuditLog log = AuditLog.open(this.temp)) {
            for (int i = 0; i < 60; i++) {
                log.record("u", "operator", "act-" + i, "t" + i, "detail-" + i + "-" + "x".repeat(20));
            }
            long attempts = AuditLog.rotateAttempts();
            assertTrue(attempts >= 1L, "必须真的尝试过轮转，否则这个用例没有意义");

            for (int i = 60; i < 260; i++) {
                log.record("u", "operator", "act-" + i, "t" + i, "detail-" + i + "-" + "x".repeat(20));
            }
            assertEquals(attempts, AuditLog.rotateAttempts(),
                    "轮转失败后不得每条记录都重试：record() 在 HTTP 线程的锁里，重试会拖住写操作");
        }
        finally {
            AuditLog.failRotateForTest(false);
        }

        String content = Files.readString(this.temp.resolve("logs").resolve("audit.jsonl"),
                StandardCharsets.UTF_8);
        assertTrue(content.contains("detail-259-"), "轮转失败后审计必须继续写入当前文件");
    }
}
