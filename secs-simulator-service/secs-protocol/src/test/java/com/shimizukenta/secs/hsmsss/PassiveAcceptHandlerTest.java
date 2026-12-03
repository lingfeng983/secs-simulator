package com.shimizukenta.secs.hsmsss;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/**
 * P1-39：accept 回调线程不能被连接生命周期占住。
 *
 * <p>被动端原来的 accept 完成回调里直接跑 {@code completedAction}，而它会一直等到
 * 这条连接结束（读线程退出或 T7 超时）。回调线程被占住时：NIO 的共享线程池被长期
 * 占用，accept 回调排队，连接一多就把回调线程耗光，新连接再也接不进来。</p>
 */
@Timeout(60)
class PassiveAcceptHandlerTest {

    @Test
    @DisplayName("the accept callback returns while the connection is still alive")
    void acceptCallbackReturnsWhileTheConnectionIsAlive() throws Exception {
        int port = freePort();

        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.socketAddress(new InetSocketAddress("127.0.0.1", port));
        config.notRebindIfPassive();
        /* T7 足够长：这条连接不会自己结束，回调返回只能是因为不再被它占住 */
        config.timeout().t7(30F);

        HsmsSsCommunicator communicator = HsmsSsCommunicator.newInstance(config);
        communicator.open();

        AbstractHsmsSsPassiveCommunicator passive =
                (AbstractHsmsSsPassiveCommunicator) communicator;

        try (Socket client = new Socket("127.0.0.1", port)) {

            awaitCallbackCount(passive, 1);

            assertEquals(1, passive.acceptedCallbackCount(),
                    "accept 回调必须立刻返回，不能等连接结束");

            /* 连接此刻还活着：说明回调返回不是因为连接断了 */
            assertTrue(client.isConnected() && !client.isClosed());
            assertFalse(peerClosed(client),
                    "对端必须还没有关闭连接：否则「回调返回」只是连接结束的副作用");
        }
        finally {
            communicator.close();
        }
    }

    @Test
    @DisplayName("a second connection is accepted while the first one is still open")
    void secondConnectionIsAcceptedWhileTheFirstIsOpen() throws Exception {
        int port = freePort();

        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.socketAddress(new InetSocketAddress("127.0.0.1", port));
        config.notRebindIfPassive();
        config.timeout().t7(30F);

        HsmsSsCommunicator communicator = HsmsSsCommunicator.newInstance(config);
        communicator.open();

        AbstractHsmsSsPassiveCommunicator passive =
                (AbstractHsmsSsPassiveCommunicator) communicator;

        try (Socket first = new Socket("127.0.0.1", port);
             Socket second = new Socket("127.0.0.1", port)) {

            awaitCallbackCount(passive, 2);

            assertEquals(2, passive.acceptedCallbackCount(),
                    "两条连接都必须被 accept，且回调都不能被连接生命周期占住");
        }
        finally {
            communicator.close();
        }
    }

    /* helpers */

    private static void awaitCallbackCount(AbstractHsmsSsPassiveCommunicator passive, int expected)
            throws InterruptedException {
        final long deadline = System.currentTimeMillis() + 10_000L;

        while (passive.acceptedCallbackCount() < expected) {
            if (System.currentTimeMillis() > deadline) {
                fail("accept 回调没有返回（期望 " + expected + " 次，实际 "
                        + passive.acceptedCallbackCount() + " 次）：回调线程被连接生命周期占住了");
            }
            Thread.sleep(25L);
        }
    }

    private static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    /** 对端是否已经关闭（读到 EOF）。 */
    private static boolean peerClosed(Socket socket) {
        try {
            socket.setSoTimeout(300);
            return socket.getInputStream().read() < 0;
        }
        catch (SocketTimeoutException e) {
            return false;
        }
        catch (IOException e) {
            return true;
        }
    }
}
