package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.app.event.EventBus;
import com.shimizukenta.secssim.app.event.MessageEvent;

/**
 * 重连带 {@code Last-Event-ID} 时，断线期间的帧要补回来。
 *
 * <p>这条链路最容易错在"没人订阅就不入缓冲"：断线的本质就是订阅者为零，
 * 那时候丢掉的帧恰恰是重连后最需要补的。用例的第二段专门覆盖这段时间。</p>
 */
class SseReplayTest {

    @Test
    void reconnectWithLastEventIdReplaysMissedFrames() throws Exception {
        EventBus bus = new EventBus();
        HttpApiServer server = HttpApiServer.start(new InetSocketAddress("127.0.0.1", 0), AccessControl.open(),
                new StubContext(), null, bus);

        try {
            String base = "http://127.0.0.1:" + server.port();
            String lastId;

            try (SseStream first = SseStream.open(server.port(), ticket(base), null)) {
                /* 登记进订阅者是另一条线程上的事，等它出现再发；否则第一条报文
                   可能落在"已连接但还没登记"的窗口里，用例就变成了赌时序 */
                long deadline = System.currentTimeMillis() + 5_000L;
                while (System.currentTimeMillis() < deadline && server.activeStreams() == 0) {
                    Thread.sleep(10L);
                }
                assertEquals(1, server.activeStreams(), "连接应已登记");

                bus.publish(message("before-1"));
                SseFrame frame = first.nextMessage();
                assertTrue(frame.data().contains("before-1"), "第一条报文应实时到达");
                lastId = frame.id();
                assertEquals("1", lastId, "帧序号应从 1 开始");
            }

            /* 断开之后发生的两条：没有订阅者，也必须进回放窗口 */
            bus.publish(message("missed-1"));
            bus.publish(message("missed-2"));

            try (SseStream second = SseStream.open(server.port(), ticket(base), lastId)) {
                SseFrame replay1 = second.nextMessage();
                SseFrame replay2 = second.nextMessage();
                assertTrue(replay1.data().contains("missed-1"), "断线期间的帧应被补发");
                assertTrue(replay2.data().contains("missed-2"), "断线期间的帧应被补发");
                assertEquals("2", replay1.id());
                assertEquals("3", replay2.id());
            }
        } finally {
            server.close();
        }
    }

    private static MessageEvent message(String body) {
        return new MessageEvent("s1", "in", 6, 11, true, body, System.currentTimeMillis());
    }

    private static String ticket(String base) throws Exception {
        HttpResponse<String> response = HttpClient.newHttpClient().send(
                HttpRequest.newBuilder(URI.create(base + "/api/v1/ticket"))
                        .timeout(Duration.ofSeconds(5))
                        .POST(HttpRequest.BodyPublishers.noBody())
                        .build(),
                HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));

        Matcher matcher = Pattern.compile("\"ticket\":\"([0-9a-f]+)\"").matcher(response.body());
        if (!matcher.find()) {
            throw new IllegalStateException("没有拿到票据: " + response.body());
        }
        return matcher.group(1);
    }

    /** 一帧 SSE（只关心 message 事件）。 */
    private record SseFrame(String id, String event, String data) {
    }

    /**
     * 裸 socket 上的 SSE 连接。
     *
     * <p>用裸 socket 是为了能给读操作设超时：看断言失败时不能挂在一次 IO 上等下去。
     * 响应是 chunked（{@code sendResponseHeaders(200, 0)}），所以这里自带一个极小的
     * chunk 解码——只在测试里用，够读 SSE 就行。</p>
     */
    private static final class SseStream implements Closeable {

        private final Socket socket;
        private final InputStream in;
        private int chunkLeft = -1;
        /** 流是否已经结束：结束还继续等就变成死循环。 */
        private boolean ended;

        private SseStream(Socket socket, InputStream in) {
            this.socket = socket;
            this.in = in;
        }

        static SseStream open(int port, String ticket, String lastEventId) throws IOException {
            Socket socket = new Socket();
            socket.setSoTimeout(10_000);
            socket.connect(new InetSocketAddress("127.0.0.1", port), 5_000);

            String target = "/api/v1/events?ticket=" + ticket
                    + (lastEventId == null ? "" : "&lastEventId=" + lastEventId);
            OutputStream out = socket.getOutputStream();
            out.write(("GET " + target + " HTTP/1.1\r\n"
                    + "Host: 127.0.0.1\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            out.flush();

            SseStream stream = new SseStream(socket, socket.getInputStream());
            String status = stream.readHeaderLine();
            if (!status.contains("200")) {
                socket.close();
                throw new IllegalStateException("SSE 建连失败: " + status);
            }
            while (!stream.readHeaderLine().isEmpty()) {
                /* 跳过响应头 */
            }
            return stream;
        }

        /** 读到下一帧 message；心跳与注释帧跳过。 */
        SseFrame nextMessage() throws IOException {
            for (;;) {
                if (this.ended) {
                    throw new IOException("SSE 流已结束，没有等到报文帧");
                }
                String id = "";
                String event = "";
                StringBuilder data = new StringBuilder();
                boolean any = false;

                String line;
                while (!(line = readBodyLine()).isEmpty()) {
                    if (line.startsWith(":")) {
                        continue;
                    }
                    any = true;
                    if (line.startsWith("id:")) {
                        id = line.substring(3).trim();
                    } else if (line.startsWith("event:")) {
                        event = line.substring(6).trim();
                    } else if (line.startsWith("data:")) {
                        if (data.length() > 0) {
                            data.append('\n');
                        }
                        data.append(line.substring(5).trim());
                    }
                }

                if (any && "message".equals(event)) {
                    return new SseFrame(id, event, data.toString());
                }
                /* 注释帧/心跳帧：不是报文，继续等下一帧 */
            }
        }

        @Override
        public void close() {
            try {
                socket.close();
            } catch (IOException ignored) {
                /* 关闭失败不影响用例结论 */
            }
        }

        /** 读一行响应头（此时还没进入 chunk 编码）。 */
        private String readHeaderLine() throws IOException {
            return readAsciiLine();
        }

        /** 读一行正文，透明处理 chunk 边界。 */
        private String readBodyLine() throws IOException {
            StringBuilder text = new StringBuilder();
            for (;;) {
                int value = readChunkedByte();
                if (value < 0) {
                    return text.toString();
                }
                if (value == '\n') {
                    if (text.length() > 0 && text.charAt(text.length() - 1) == '\r') {
                        text.setLength(text.length() - 1);
                    }
                    return text.toString();
                }
                text.append((char) value);
            }
        }

        private int readChunkedByte() throws IOException {
            if (this.chunkLeft == 0) {
                /* 块数据后面固定的 CRLF */
                readAsciiLine();
                this.chunkLeft = -1;
            }
            if (this.chunkLeft < 0) {
                String sizeLine = readAsciiLine();
                String size = sizeLine.split(";")[0].trim();
                this.chunkLeft = size.isEmpty() ? -1 : Integer.parseInt(size, 16);
                if (this.chunkLeft <= 0) {
                    this.ended = true;
                    return -1;
                }
            }
            int value = this.in.read();
            if (value < 0) {
                this.ended = true;
                return -1;
            }
            this.chunkLeft -= 1;
            return value;
        }

        private String readAsciiLine() throws IOException {
            StringBuilder text = new StringBuilder();
            for (;;) {
                int value = this.in.read();
                if (value < 0) {
                    return text.toString();
                }
                if (value == '\n') {
                    if (text.length() > 0 && text.charAt(text.length() - 1) == '\r') {
                        text.setLength(text.length() - 1);
                    }
                    return text.toString();
                }
                text.append((char) value);
            }
        }
    }

    /** 最小上下文桩。 */
    private static final class StubContext implements ApiContext {

        @Override
        public String mode() {
            return "test";
        }

        @Override
        public String version() {
            return "test";
        }

        @Override
        public String extraHealthJson() {
            return "";
        }

        @Override
        public void requestShutdown() {
            /* 桩 */
        }
    }
}
