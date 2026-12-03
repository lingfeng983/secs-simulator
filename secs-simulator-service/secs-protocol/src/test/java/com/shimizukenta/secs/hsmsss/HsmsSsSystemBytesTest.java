package com.shimizukenta.secs.hsmsss;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Optional;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * P1-69：SystemBytes 的低 16 位会回绕，在途事务不能因此互相串台。
 *
 * <p>SystemBytes 只有 16 位计数器，回绕后同一个 key 上可能同时挂着多条在途事务。
 * 原来的应答表一个 key 只存一条 Pack：后登记的事务把先登记的顶掉，先登记的那条
 * 永远收不到应答（白等一个 T3），后登记的那条会拿到先前那条的应答——两条事务的
 * 应答互相串台。</p>
 */
class HsmsSsSystemBytesTest {

    /** 带指定 SystemBytes 的数据帧。 */
    private static HsmsSsMessage dataMessage(int stream, int function, int systemBytes) {
        return new HsmsSsMessage(new byte[] {
                0, 1, (byte) stream, (byte) function, 0, 0,
                (byte) (systemBytes >> 24),
                (byte) (systemBytes >> 16),
                (byte) (systemBytes >> 8),
                (byte) (systemBytes)
        });
    }

    /**
     * 同 SystemBytes 的两条事务必须各自保留自己的等待对象。
     *
     * <p>原来 {@code entry()} 用 {@code put} 覆盖：第二条登记时第一条的 Pack 就没了。
     * 第一条事务的应答会被判成「没有等待者」而流回接收路径，事务本身白等一个 T3；
     * 更糟的是 stream/function 相同的时候，第一条事务会拿到第二条事务的应答。</p>
     */
    @Test
    @DisplayName("two transactions with the same system-bytes keep their own reply slot")
    void collidingTransactionsKeepTheirOwnReplySlot() throws InterruptedException {
        HsmsSsReplyMessageManager manager = new HsmsSsReplyMessageManager();

        HsmsSsMessage first = dataMessage(1, 1, 5);
        HsmsSsMessage second = dataMessage(6, 11, 5);

        manager.entry(first);
        manager.entry(second);

        /* 第一条事务的应答（S1F2）必须被第一条事务收下 */
        assertTrue(manager.put(dataMessage(1, 2, 5)).isEmpty(),
                "S1F2 必须被第一条事务消费");
        Optional<HsmsSsMessage> firstReply = manager.reply(first, 1L, TimeUnit.SECONDS);
        assertTrue(firstReply.isPresent(), "第一条事务必须收到自己的应答");

        /* 第二条事务的应答（S6F12）必须被第二条事务收下 */
        assertTrue(manager.put(dataMessage(6, 12, 5)).isEmpty(),
                "S6F12 必须被第二条事务消费");
        Optional<HsmsSsMessage> secondReply = manager.reply(second, 1L, TimeUnit.SECONDS);
        assertTrue(secondReply.isPresent(), "第二条事务必须收到自己的应答");
    }

    /**
     * 同 SystemBytes、且 stream/function 也相同的两条事务：按登记顺序分配应答，
     * 不能丢、也不能两条都拿到同一条应答。
     */
    @Test
    @DisplayName("colliding transactions with the same stream get the replies in order")
    void collidingTransactionsWithSameStreamGetRepliesInOrder() throws InterruptedException {
        HsmsSsReplyMessageManager manager = new HsmsSsReplyMessageManager();

        HsmsSsMessage first = dataMessage(1, 1, 5);
        HsmsSsMessage second = dataMessage(1, 1, 5);

        manager.entry(first);
        manager.entry(second);

        assertTrue(manager.put(dataMessage(1, 2, 5)).isEmpty(), "第一条应答必须被消费");
        assertTrue(manager.put(dataMessage(1, 2, 5)).isEmpty(), "第二条应答必须被消费");

        assertTrue(manager.reply(first, 1L, TimeUnit.SECONDS).isPresent(),
                "第一条事务必须收到应答");
        assertTrue(manager.reply(second, 1L, TimeUnit.SECONDS).isPresent(),
                "第二条事务必须收到应答（不能因为 key 相同就被顶掉）");
    }

    /**
     * 通信器生成 SystemBytes 时必须占位：同一个值不能在还在途时被再次发出。
     */
    @Test
    @DisplayName("a generated system-bytes is reserved while it is in flight")
    void generatedSystemBytesIsReservedWhileInFlight() {
        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        HsmsSsCommunicator communicator = HsmsSsCommunicator.newInstance(config);
        AbstractHsmsSsCommunicator base = (AbstractHsmsSsCommunicator) communicator;

        int before = base.reservedSystemBytesCount();

        byte[] first = base.systemBytes();

        assertEquals(before + 1, base.reservedSystemBytesCount(),
                "生成的 SystemBytes 必须被占用：在途事务期间不能再发出同一个值");

        byte[] second = base.systemBytes();

        assertNotEquals(low16(first), low16(second),
                "两次发出的 SystemBytes 低 16 位必须不同：回绕后撞号会让应答无法区分归属");
    }

    /** SystemBytes 的低 16 位（计数器部分）。 */
    private static int low16(byte[] systemBytes) {
        return ((systemBytes[2] & 0xFF) << 8) | (systemBytes[3] & 0xFF);
    }
}
