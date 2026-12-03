package com.shimizukenta.secs.hsmsss;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/**
 * P1-42 / P1-43：socket 写必须收敛到出站写线程。
 *
 * <p>原来的写操作在调用线程上执行，并用 {@code synchronized(channel)} 串行化：</p>
 * <ul>
 * <li>读线程在回 S9F7 时会直接卡在 socket 写上——对端不收数据时，一帧应答就能让
 * 整条链路停止收包（P1-43）；</li>
 * <li>一条慢速写会把同一条 socket 上其它发送全部堵住（队头阻塞，P1-42）。</li>
 * </ul>
 *
 * <p>现在所有 socket 写都在出站写线程上完成：调用线程只组帧入队。</p>
 */
@Timeout(60)
class HsmsSsOutboundWriterTest {

    @Test
    @DisplayName("the S9F7 illegal-data reply is written by the outbound writer thread, not the read thread")
    void illegalDataReplyIsWrittenByTheOutboundWriter() throws Exception {
        int port = freePort();

        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.socketAddress(new InetSocketAddress("127.0.0.1", port));
        config.notRebindIfPassive();
        config.timeout().t7(20F);

        HsmsSsCommunicator communicator = HsmsSsCommunicator.newInstance(config);
        communicator.open();

        AbstractHsmsSsCommunicator base = (AbstractHsmsSsCommunicator) communicator;

        try (Socket client = new Socket("127.0.0.1", port)) {

            /* 先 SELECT，让被动端把这条连接登记为选中连接 */
            write(client, frame(10, controlHead((byte) 0, (byte) 1, 1)));

            byte[] selectRsp = readFrame(client, 5000);
            assertEquals(2, selectRsp[5] & 0xFF, "SELECT_RSP expected");

            /*
             * body 非法：BINARY（0x41，1 字节长度）声明 5 字节，却只剩 1 字节。
             * 解析失败 → E5 要求回 S9F7（Illegal Data）。
             */
            byte[] head = new byte[] { 0, 0, 1, 1, 0, 0, 0, 0, 0, 7 };
            write(client, frame(13, head), new byte[] { 0x41, 0x05, 0x41 });

            byte[] s9f7 = readFrame(client, 8000);
            assertEquals(9, s9f7[2] & 0xFF, "S9F7 expected (stream 9)");
            assertEquals(7, s9f7[3] & 0xFF, "S9F7 expected (function 7)");

            assertTrue(base.outboundWriteCount() > 0, "必须观察到出站写");
            assertEquals(0, base.outboundWriteCountOffWriterThread(),
                    "所有 socket 写都必须发生在出站写线程上：读线程是唯一在收包的线程，"
                            + "在它上面写 socket 会让整条链路停止收包（P1-43）");
        }
        finally {
            communicator.close();
        }
    }

    /**
     * 同一连接上的所有出站帧都由出站写线程发出：业务线程不得直接写 socket。
     */
    @Test
    @DisplayName("every outbound frame of a connection is written by the outbound writer thread")
    void everyOutboundFrameIsWrittenByTheWriterThread() throws Exception {
        int port = freePort();

        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.socketAddress(new InetSocketAddress("127.0.0.1", port));
        config.notRebindIfPassive();
        config.timeout().t7(20F);

        HsmsSsCommunicator communicator = HsmsSsCommunicator.newInstance(config);
        communicator.open();

        AbstractHsmsSsCommunicator base = (AbstractHsmsSsCommunicator) communicator;

        try (Socket client = new Socket("127.0.0.1", port)) {

            write(client, frame(10, controlHead((byte) 0, (byte) 1, 1)));
            readFrame(client, 5000);

            write(client, frame(10, controlHead((byte) 0, (byte) 5, 2)));
            readFrame(client, 5000);

            await(() -> base.outboundWriteCount() >= 2, 5000L);

            assertTrue(base.outboundWriteCount() >= 2, "必须观察到出站写");
            assertEquals(0, base.outboundWriteCountOffWriterThread(),
                    "出站帧必须由出站写线程写出");
        }
        finally {
            communicator.close();
        }
    }

    /* helpers */

    private static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    private static void await(java.util.function.BooleanSupplier cond, long timeoutMs) {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            if (cond.getAsBoolean()) {
                return;
            }
            sleep(25L);
        }
        fail("condition not met within " + timeoutMs + " ms");
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        }
        catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            fail("interrupted");
        }
    }

    /** 4 字节长度 + 10 字节头 */
    private static byte[] frame(int length, byte[] head) {
        byte[] bs = new byte[14];
        ByteBuffer b = ByteBuffer.wrap(bs);
        b.putInt(length);
        b.put(head);
        return bs;
    }

    private static byte[] controlHead(byte p, byte s, int systemBytes) {
        return new byte[] {
                0, 0, 0, 0, p, s,
                (byte) (systemBytes >> 24),
                (byte) (systemBytes >> 16),
                (byte) (systemBytes >> 8),
                (byte) (systemBytes)
        };
    }

    private static void write(Socket socket, byte[]... chunks) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] chunk : chunks) {
            out.write(chunk);
        }
        socket.getOutputStream().write(out.toByteArray());
        socket.getOutputStream().flush();
    }

    /** 读一帧，返回 10 字节头（body 被丢弃） */
    private static byte[] readFrame(Socket socket, int timeoutMs) throws IOException {
        socket.setSoTimeout(timeoutMs);
        java.io.DataInputStream in = new java.io.DataInputStream(socket.getInputStream());
        int length = in.readInt();
        byte[] head = new byte[10];
        in.readFully(head);
        if (length > 10) {
            in.readFully(new byte[length - 10]);
        }
        return head;
    }
}
