package com.shimizukenta.secssim.app.event;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.shimizukenta.jsonhub.JsonHub;

/** 报文落盘、重启回读与过滤。 */
class MessageLogTest {

    @TempDir
    Path temp;

    @Test
    void appendsJsonLinesAndReloadsTailAcrossRestart() throws Exception {
        MessageEvent first = new MessageEvent("s1", "in", 1, 3, true,
                "<A [4] \"PING\">\n第二行", 1_000L);
        MessageEvent second = new MessageEvent("s2", "out", 6, 11, false,
                "<L [2] <U4 1> <U4 2>>", 2_000L);

        try (MessageLog log = MessageLog.open(this.temp)) {
            log.append(first);
            log.append(second);
        }

        Path file = this.temp.resolve("logs").resolve("messages.jsonl");
        String lines = Files.readString(file, StandardCharsets.UTF_8);
        assertEquals(2, lines.lines().count());
        assertTrue(lines.contains("\"direction\":\"in\""), lines);
        assertTrue(lines.contains("PING"), lines);

        try (MessageLog reopened = MessageLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(reopened.recentJson(10, "", ""));
            assertEquals(2, root.get("messages").length());
            assertEquals(2, root.get("total").intValue());
            assertFalse(root.get("truncated").booleanValue());

            JsonHub restored = root.get("messages").get(0);
            assertEquals("s1", restored.get("sessionId").optionalString().orElse(""));
            assertEquals("in", restored.get("direction").optionalString().orElse(""));
            assertEquals(1, restored.get("stream").intValue());
            assertEquals(3, restored.get("function").intValue());
            assertTrue(restored.get("wbit").booleanValue());
            assertEquals(first.body(), restored.get("body").optionalString().orElse(""));
            assertEquals(1_000L, restored.get("at").longValue());

            assertEquals(2, reopened.recentJsonl(10, "", "", 0L, null, null).lines().count());
        }
    }

    @Test
    void splitsDeviceAndHostLogsPerObject() throws Exception {
        try (MessageLog log = MessageLog.open(this.temp)) {
            log.append(new MessageEvent("line1", "in", 1, 3, true, "<A \"REQ\">", 1_000L));
            log.append(new MessageEvent("line1", "out", 1, 4, false, "<A \"ACK\">", 1_100L));
            log.append(new MessageEvent("line2", "in", 6, 11, false, "<L>", 1_200L));
            log.append(new MessageEvent("a/b", "out", 2, 17, false, "<L>", 1_300L));
            log.append(MessageEvent.ofHost("host-9", "in", 1, 3, true, "<A \"REQ\">", 1_400L));
            log.append(MessageEvent.ofHost("host-9", "out", 1, 4, false, "<A \"ACK\">", 1_500L));
        }

        Path devices = this.temp.resolve("logs").resolve("devices");
        Path hosts = this.temp.resolve("logs").resolve("hosts");

        String deviceLine1 = Files.readString(devices.resolve("line1.jsonl"), StandardCharsets.UTF_8);
        assertEquals(2, deviceLine1.lines().count(), "设备文件只含本会话的进出报文");
        assertTrue(deviceLine1.contains("\"sessionId\":\"line1\""), deviceLine1);
        assertTrue(deviceLine1.contains("\"perspective\":\"device\""), deviceLine1);

        /* 主机的详细日志按实例 id 落盘：远程主机没有会话 id，旧实现会整段丢掉 */
        String host9 = Files.readString(hosts.resolve("host-9.jsonl"), StandardCharsets.UTF_8);
        assertEquals(2, host9.lines().count(), "主机文件只含本实例的收发报文");
        assertTrue(host9.contains("\"perspective\":\"host\""), host9);
        assertTrue(host9.contains("\"hostId\":\"host-9\""), host9);
        /* 主文件按设备视角记（in = 设备收到），主机文件要翻成主机视角 */
        assertTrue(host9.contains("\"direction\":\"out\""), host9);
        assertTrue(host9.contains("\"direction\":\"in\""), host9);

        assertEquals(1, Files.readString(devices.resolve("line2.jsonl"), StandardCharsets.UTF_8)
                .lines().count(), "另一台设备的文件不串");
        assertTrue(Files.isRegularFile(devices.resolve("a_b.jsonl")), "非法字符要转义成安全文件名");
        /* 设备报文不再被翻成「主机视角」塞进 hosts/<会话>.jsonl：主机已是独立实体 */
        assertFalse(Files.exists(hosts.resolve("line1.jsonl")),
                "设备会话不该再生成主机视角的拆分文件");
    }

    @Test
    void historyReadsObjectLogsBeyondTheMemoryRing() throws Exception {
        try (MessageLog log = MessageLog.open(this.temp, 3)) {
            for (int i = 0; i < 20; i++) {
                log.append(new MessageEvent("dev-1", i % 2 == 0 ? "in" : "out",
                        1, i, false, "b-" + i, 1_000L + i));
            }
            log.append(MessageEvent.ofHost("host-1", "in", 2, 17, false, "h-0", 2_000L));
            log.append(MessageEvent.ofHost("host-1", "out", 2, 18, false, "h-1", 2_001L));
            log.append(new MessageEvent("dev-2", "in", 1, 1, false, "other", 3_000L));
        }

        try (MessageLog log = MessageLog.open(this.temp, 3)) {
            /* 内存环只有 3 条，但磁盘上的设备日志有 20 条 */
            JsonHub page1 = JsonHub.fromJson(log.historyJson("dev-1", "", "", 0L, 0L, null, null, 5));
            assertEquals(5, page1.get("messages").length());
            assertEquals("file", page1.get("source").optionalString().orElse(""));
            assertTrue(page1.get("hasMore").booleanValue(), "还有更早的记录");
            assertEquals("b-15", page1.get("messages").get(0).get("body").optionalString().orElse(""),
                    "返回按时间正序：本页第一条是最旧的那条");
            assertEquals("b-19", page1.get("messages").get(4).get("body").optionalString().orElse(""));

            long nextBefore = page1.get("nextBefore").longValue();
            long nextSeq = page1.get("nextSeq").longValue();
            JsonHub page2 = JsonHub.fromJson(log.historyJson("dev-1", "", "", nextBefore, nextSeq,
                    null, null, 5));
            assertEquals(5, page2.get("messages").length());
            assertEquals("b-10", page2.get("messages").get(0).get("body").optionalString().orElse(""));
            assertEquals("b-14", page2.get("messages").get(4).get("body").optionalString().orElse(""));

            /* 方向过滤按对象自己的视角：设备 in = 设备收到 */
            JsonHub inbound = JsonHub.fromJson(log.historyJson("dev-1", "", "in", 0L, 0L, null, null, 50));
            assertEquals(10, inbound.get("messages").length());
            assertFalse(inbound.get("hasMore").booleanValue());

            /* 主机文件是主机视角：host 发出记 out */
            JsonHub hostPage = JsonHub.fromJson(log.historyJson("", "host-1", "", 0L, 0L, null, null, 10));
            assertEquals(2, hostPage.get("messages").length());
            assertEquals("out", hostPage.get("messages").get(0).get("direction").optionalString().orElse(""));
            assertEquals("host", hostPage.get("messages").get(0).get("perspective").optionalString().orElse(""));
            assertEquals("h-0", hostPage.get("messages").get(0).get("body").optionalString().orElse(""));

            /* 别的设备的报文不会串进来 */
            JsonHub other = JsonHub.fromJson(log.historyJson("dev-2", "", "", 0L, 0L, null, null, 10));
            assertEquals(1, other.get("messages").length());

            /* 没有目标对象：不猜，交给调用方判 400 */
            assertNull(log.historyJson("", "", "", 0L, 0L, null, null, 10));
        }
    }

    @Test
    void historyPagesWithinTheSameMillisecond() throws Exception {
        try (MessageLog log = MessageLog.open(this.temp, 2)) {
            for (int i = 0; i < 6; i++) {
                log.append(new MessageEvent("dev-1", "in", 1, 1, false, "same-ms-" + i, 9_000L));
            }
        }
        try (MessageLog log = MessageLog.open(this.temp, 2)) {
            JsonHub page1 = JsonHub.fromJson(log.historyJson("dev-1", "", "", 0L, 0L, null, null, 2));
            assertEquals(2, page1.get("messages").length());
            assertEquals("same-ms-4", page1.get("messages").get(0).get("body").optionalString().orElse(""));
            assertTrue(page1.get("hasMore").booleanValue());

            JsonHub page2 = JsonHub.fromJson(log.historyJson("dev-1", "", "",
                    page1.get("nextBefore").longValue(), page1.get("nextSeq").longValue(),
                    null, null, 2));
            assertEquals("same-ms-2", page2.get("messages").get(0).get("body").optionalString().orElse(""));
            assertEquals("same-ms-3", page2.get("messages").get(1).get("body").optionalString().orElse(""));

            JsonHub page3 = JsonHub.fromJson(log.historyJson("dev-1", "", "",
                    page2.get("nextBefore").longValue(), page2.get("nextSeq").longValue(),
                    null, null, 2));
            assertEquals("same-ms-0", page3.get("messages").get(0).get("body").optionalString().orElse(""));
            assertEquals("same-ms-1", page3.get("messages").get(1).get("body").optionalString().orElse(""));
            assertFalse(page3.get("hasMore").booleanValue(), "翻到底了");
        }
    }

    @Test
    void historyFollowsRotatedFiles() throws Exception {
        System.setProperty("secssim.messages.maxBytes", "1024");
        try {
            try (MessageLog log = MessageLog.open(this.temp, 2)) {
                for (int i = 0; i < 80; i++) {
                    log.append(new MessageEvent("dev-1", "in", 1, 3, false,
                            "payload-" + i + "-" + "x".repeat(40), 1_000L + i));
                }
            }
        }
        finally {
            System.clearProperty("secssim.messages.maxBytes");
        }
        assertTrue(Files.isRegularFile(this.temp.resolve("logs").resolve("devices").resolve("dev-1.jsonl.1")),
                "对象日志也要轮转");

        try (MessageLog log = MessageLog.open(this.temp, 2)) {
            JsonHub page = JsonHub.fromJson(log.historyJson("dev-1", "", "", 0L, 0L, null, null, 5));
            assertEquals(5, page.get("messages").length());
            assertEquals("payload-75", page.get("messages").get(0).get("body").optionalString().orElse("").substring(0, 10));
        }
    }

    @Test
    void keepsHostIdAcrossRestart() throws Exception {
        /* 远程主机的报文也要落盘：重启后消息监控页仍能按 hostId 归属到实例上。 */
        try (MessageLog log = MessageLog.open(this.temp)) {
            log.append(MessageEvent.ofHost("host-9", "in", 1, 3, true, "<A \"REQ\">", 1_000L));
            log.append(MessageEvent.ofHost("host-9", "out", 1, 4, false, "<A \"ACK\">", 1_100L));
            /* 设备会话自己发布的报文没有主机标记 */
            log.append(new MessageEvent("line1", "in", 1, 1, true, "", 1_200L));
        }

        try (MessageLog reopened = MessageLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(reopened.recentJson(10, "", ""));
            assertEquals(3, root.get("messages").length());
            assertEquals("host-9",
                    root.get("messages").get(0).get("hostId").optionalString().orElse(""));
            /* 旧行/设备行读回空串而不是缺字段：前端据此判"设备侧发布" */
            assertEquals("",
                    root.get("messages").get(2).get("hostId").optionalString().orElse("x"));
        }
    }

    @Test
    void filtersAndMarksTruncation() throws Exception {
        try (MessageLog log = MessageLog.open(this.temp)) {
            for (int i = 0; i < 5; i++) {
                log.append(new MessageEvent("s1", i % 2 == 0 ? "in" : "out",
                        1, i, false, "body-" + i, 1_000L + i));
            }
        }

        try (MessageLog log = MessageLog.open(this.temp)) {
            JsonHub all = JsonHub.fromJson(log.recentJson(10, "s1", ""));
            assertEquals(5, all.get("messages").length());

            JsonHub filtered = JsonHub.fromJson(log.recentJson(2, "s1", "in"));
            assertEquals(3, filtered.get("total").intValue());
            assertEquals(2, filtered.get("messages").length());
            assertTrue(filtered.get("truncated").booleanValue());
            assertEquals(4, filtered.get("messages").get(1).get("function").intValue());

            JsonHub missing = JsonHub.fromJson(log.recentJson(10, "nope", ""));
            assertEquals(0, missing.get("messages").length());
        }
    }

    @Test
    void repairsACrashTruncatedLastLineBeforeAppending() throws Exception {
        Path dir = this.temp.resolve("logs");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("messages.jsonl"), "{\"sessionId\":\"broken\"",
                StandardCharsets.UTF_8);

        try (MessageLog log = MessageLog.open(this.temp)) {
            log.append(new MessageEvent("s1", "out", 1, 2, false, "after-crash", 7L));
        }

        String lines = Files.readString(dir.resolve("messages.jsonl"), StandardCharsets.UTF_8);
        assertEquals(2, lines.lines().count(), lines);
        try (MessageLog log = MessageLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(log.recentJson(10, "", ""));
            assertEquals(1, root.get("messages").length(), "半截旧行仍应被跳过");
            assertEquals("after-crash", root.get("messages").get(0).get("body").optionalString().orElse(""));
        }
    }

    @Test
    void rotatesWhenFileExceedsConfiguredSize() throws Exception {
        System.setProperty("secssim.messages.maxBytes", "1024");
        try {
            try (MessageLog log = MessageLog.open(this.temp)) {
                for (int i = 0; i < 60; i++) {
                    log.append(new MessageEvent("s1", "in", 1, 3, false,
                            "payload-" + i + "-" + "x".repeat(40), 1_000L + i));
                }
            }
        }
        finally {
            System.clearProperty("secssim.messages.maxBytes");
        }

        Path dir = this.temp.resolve("logs");
        Path rotated = dir.resolve("messages.jsonl.1");
        assertTrue(Files.isRegularFile(rotated), "超过上限后必须轮转出 .1 文件");
        assertTrue(Files.size(dir.resolve("messages.jsonl")) < 4_096L,
                "当前文件应在轮转后保持较小体积");

        /* 轮转不丢可读性：主文件仍然是合法 JSONL */
        for (String line : Files.readAllLines(dir.resolve("messages.jsonl"), StandardCharsets.UTF_8)) {
            if ( ! line.isBlank() ) {
                JsonHub.fromJson(line);
            }
        }

        try (MessageLog reopened = MessageLog.open(this.temp)) {
            assertTrue(reopened.recentJson(100, "", "").contains("payload-59"),
                    "重启后从当前文件尾部恢复");
        }
    }

    @Test
    void ignoresCorruptLinesInsteadOfDroppingHistory() throws Exception {
        Path dir = this.temp.resolve("logs");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("messages.jsonl"),
                "not json\n"
                        + "{\"sessionId\":\"s1\",\"direction\":\"out\",\"stream\":1,"
                        + "\"function\":2,\"wbit\":false,\"body\":\"ok\",\"at\":5}\n"
                        + "{\"direction\":\"sideways\"}\n",
                StandardCharsets.UTF_8);

        try (MessageLog log = MessageLog.open(this.temp)) {
            JsonHub root = JsonHub.fromJson(log.recentJson(10, "", ""));
            assertEquals(1, root.get("messages").length());
            assertEquals("ok", root.get("messages").get(0).get("body").optionalString().orElse(""));
        }
    }

    @Test
    void failedRotationIsNotRetriedForEveryLine() throws Exception {
        System.setProperty("secssim.messages.maxBytes", "512");
        MessageLog.failRotateForTest(true);
        try (MessageLog log = MessageLog.open(this.temp)) {
            for (int i = 0; i < 60; i++) {
                log.append(new MessageEvent("s1", "in", 1, 3, false,
                        "payload-" + i + "-" + "x".repeat(40), 1_000L + i));
            }
            assertTrue(log.awaitDrainedForTest(10_000L), "写线程必须把队列写空");
            long attempts = MessageLog.rotateAttempts();
            assertTrue(attempts >= 1L, "必须真的尝试过轮转，否则这个用例没有意义");

            /* 再写很多行：每次 write 都超过上限，但不该每行重试一次完整轮转 */
            for (int i = 60; i < 260; i++) {
                log.append(new MessageEvent("s1", "in", 1, 3, false,
                        "payload-" + i + "-" + "x".repeat(40), 1_000L + i));
            }
            assertTrue(log.awaitDrainedForTest(10_000L), "写线程必须把队列写空");
            assertEquals(attempts, MessageLog.rotateAttempts(),
                    "轮转失败后不得逐行重试：每行一次关句柄 + move 会把写线程（以及停机）拖死");
        }
        finally {
            MessageLog.failRotateForTest(false);
            System.clearProperty("secssim.messages.maxBytes");
        }

        String content = Files.readString(this.temp.resolve("logs").resolve("messages.jsonl"),
                StandardCharsets.UTF_8);
        assertTrue(content.contains("payload-259-"), "轮转失败后报文必须继续追加到当前文件");
    }
}
