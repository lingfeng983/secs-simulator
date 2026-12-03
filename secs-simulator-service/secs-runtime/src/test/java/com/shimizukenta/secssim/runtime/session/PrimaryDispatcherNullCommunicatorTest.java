package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.app.session.EquipmentControlState;
import com.shimizukenta.secs.SecsMessage;
import com.shimizukenta.secs.secs1.Secs1Message;
import com.shimizukenta.secs.secs2.Secs2;

/**
 * P1-6：链路中途关闭时不得抛 NPE。
 *
 * <p>报文在 socket 读线程上分发，链路随时可能在这一刻被断开
 * （{@code SessionLifecycle} 会把 communicator 置空）。以前直接
 * {@code this.communicator.get().gem()}：NPE 被宽 catch 吞成一条会话错误日志，
 * 主机那边只看到 T3 超时，现场既查不到原因也复现不了。</p>
 *
 * <p>语义就是"链路已经不在了，这条在途报文安静丢弃"。</p>
 */
class PrimaryDispatcherNullCommunicatorTest {

    @Test
    void dispatchWithoutCommunicatorIsSilentlyDropped() {
        List<Exception> errors = new ArrayList<>();

        PrimaryDispatcher dispatcher = new PrimaryDispatcher(
                () -> null,
                null,
                null,
                null,
                () -> EquipmentControlState.OFFLINE,
                state -> { },
                primary -> { },
                errors::add,
                "sess-1");

        dispatcher.dispatch(primary(1, 1));

        assertTrue(errors.isEmpty(), "链路已断时不得抛异常（NPE），实际: " + errors);
    }

    @Test
    void dispatchOfASecondaryIsAlsoDroppedQuietly() {
        List<Exception> errors = new ArrayList<>();

        PrimaryDispatcher dispatcher = new PrimaryDispatcher(
                () -> null,
                null,
                null,
                null,
                () -> EquipmentControlState.OFFLINE,
                state -> { },
                primary -> { },
                errors::add,
                "sess-1");

        dispatcher.dispatch(primary(2, 34));

        assertTrue(errors.isEmpty(), "链路已断时不得抛异常（NPE），实际: " + errors);
    }

    /* ---------- helpers ---------- */

    /** 造一条 primary 报文（SECS-I 头 10 字节：设备号 / 流 / 功能 / SystemBytes）。 */
    private static SecsMessage primary(int stream, int function) {
        byte[] head = new byte[10];
        head[1] = 0x01;
        head[2] = (byte) stream;
        head[3] = (byte) function;
        head[9] = 0x01;
        return new Secs1Message(head, Secs2.empty());
    }
}
