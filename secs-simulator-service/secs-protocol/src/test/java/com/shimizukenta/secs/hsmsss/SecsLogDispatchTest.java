package com.shimizukenta.secs.hsmsss;

import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/**
 * P1-40 回归：把 5 条队列合并到一条分发线程后，日志一条都不能丢。
 *
 * <p>合并后的空闲等待一度写成 {@code logQueue.poll(5ms, MILLISECONDS)}：
 * {@code poll} 会<b>取走</b>元素并把结果丢掉，那一条日志就此凭空消失。现场表现是
 * 「日志停在那里不动」——日志监听器再也收不到任何东西。</p>
 *
 * <p>现在空闲等待用条件变量：入队时 signal，分发线程醒来再取，既不丢也不空转。</p>
 */
@Timeout(60)
class SecsLogDispatchTest {

    private final List<Object> logs = new CopyOnWriteArrayList<>();

    @Test
    @DisplayName("logs keep being delivered to the listener")
    void logsAreDeliveredToListeners() throws Exception {
        int port = freePort();

        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.socketAddress(new InetSocketAddress("127.0.0.1", port));
        config.notRebindIfPassive();

        HsmsSsCommunicator communicator = HsmsSsCommunicator.newInstance(config);
        communicator.addSecsLogListener(log -> this.logs.add(log));
        communicator.open();

        try {
            /* 绑定阶段的日志必须送达 */
            awaitLogs(1, 5000L);

            /* 连接阶段的日志也必须送达：分发线程不能只送出第一条 */
            try (Socket client = new Socket("127.0.0.1", port)) {
                awaitLogs(2, 5000L);
            }
        }
        finally {
            communicator.close();
        }
    }

    private void awaitLogs(int expected, long timeoutMs) throws InterruptedException {
        final long deadline = System.currentTimeMillis() + timeoutMs;

        while (this.logs.size() < expected) {
            if (System.currentTimeMillis() > deadline) {
                fail("日志没有送达（期望 " + expected + " 条，实际 " + this.logs.size()
                        + " 条）：分发线程把日志吃掉了");
            }
            Thread.sleep(25L);
        }

        assertTrue(this.logs.size() >= expected);
    }

    private static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }
}
