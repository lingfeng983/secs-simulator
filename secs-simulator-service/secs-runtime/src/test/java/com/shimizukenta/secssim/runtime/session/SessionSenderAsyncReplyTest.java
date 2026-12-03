package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.core.ManualEngineClock;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;
import com.shimizukenta.secs.SecsCommunicateTimeoutException;
import com.shimizukenta.secs.SecsCommunicator;
import com.shimizukenta.secs.SecsLogListener;
import com.shimizukenta.secs.SecsMessage;
import com.shimizukenta.secs.SecsMessagePassThroughListener;
import com.shimizukenta.secs.SecsMessageReceiveListener;
import com.shimizukenta.secs.SecsCommunicatableStateChangeListener;
import com.shimizukenta.secs.gem.Gem;
import com.shimizukenta.secs.secs1.Secs1Message;
import com.shimizukenta.secs.secs2.Secs2;

/**
 * P1-41：应答路径不得同步阻塞写 socket。
 *
 * <p>写 socket 在对端零窗口时会阻塞到 T6（默认 5 秒）。应答是在协议分发线程里
 * 发的，同步写会把整条链路的分发堵住——后面的报文进不了主机，主机那边表现为一串
 * T3 超时，现场完全看不出是"应答写不出去"。</p>
 *
 * <p>现在应答只入队，由专门的发送线程按序写出：调用线程立刻返回。</p>
 */
class SessionSenderAsyncReplyTest {

    @Test
    void replyReturnsWithoutWaitingForTheSocketWrite() throws Exception {
        HsmsSessionRuntime session = runtime(new ManualEngineClock(0L), "reply-async", "V1");
        BlockingCommunicator communicator = new BlockingCommunicator();
        session.communicator = communicator;
        try {
            long start = System.nanoTime();
            session.sender.reply(primary(), 1, 2, Secs2.empty());
            long elapsedMs = (System.nanoTime() - start) / 1_000_000L;

            assertTrue(elapsedMs < 500L,
                    "应答只入队，不得等写 socket 完成；实际耗时 " + elapsedMs + " ms");

            assertTrue(communicator.awaitSend(10_000L), "应答必须真的发出去");
            assertTrue(communicator.sendThread().startsWith("secs-reply-"),
                    "应答必须由专用发送线程写出，实际线程 " + communicator.sendThread());
        } finally {
            session.communicator = null;
            session.close();
        }
    }

    /* ---------- helpers ---------- */

    private HsmsSessionRuntime runtime(ManualEngineClock clock, String id, String marker) {
        EquipmentSpec demo = DemoEquipment.twoChambers(marker, 10);
        CompilationResult compiled = EquipmentCompiler.compile(demo);
        try {
            var spec = new com.shimizukenta.secssim.app.session.SessionSpec(
                    id, true, "127.0.0.1", 0, 10, 1L, demo);
            return new HsmsSessionRuntime(spec, compiled.equipment(), clock);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static SecsMessage primary() {
        byte[] head = new byte[10];
        head[1] = 0x01;
        head[2] = 0x01;
        head[3] = 0x01;
        head[9] = 0x01;
        return new Secs1Message(head, Secs2.empty());
    }

    /** 假通讯器：写 socket 睡 1.5 秒（模拟对端零窗口）。 */
    private static final class BlockingCommunicator implements SecsCommunicator {

        private final CountDownLatch sent = new CountDownLatch(1);
        private volatile String sendThread = "";

        boolean awaitSend(long timeoutMs) throws InterruptedException {
            return this.sent.await(timeoutMs, TimeUnit.MILLISECONDS);
        }

        String sendThread() {
            return this.sendThread;
        }

        @Override
        public Optional<SecsMessage> send(SecsMessage primary, int strm, int func, boolean wbit,
                                           Secs2 secs2) {
            this.sendThread = Thread.currentThread().getName();
            try {
                Thread.sleep(1_500L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            this.sent.countDown();
            return Optional.empty();
        }

        @Override
        public void open() {
            /* 假通讯器：不需要真的开 */
        }

        @Override
        public boolean isOpen() {
            return true;
        }

        @Override
        public boolean isClosed() {
            return false;
        }

        @Override
        public Gem gem() {
            return null;
        }

        @Override
        public int deviceId() {
            return 1;
        }

        @Override
        public boolean isEquip() {
            return true;
        }

        @Override
        public void openAndWaitUntilCommunicating() {
            /* 假通讯器：不需要真的建链 */
        }

        @Override
        public void openAndWaitUntilCommunicating(long timeoutMs) throws SecsCommunicateTimeoutException {
            /* 假通讯器：不需要真的建链 */
        }

        @Override
        public Optional<SecsMessage> send(int strm, int func, boolean wbit) {
            return Optional.empty();
        }

        @Override
        public Optional<SecsMessage> send(int strm, int func, boolean wbit, Secs2 secs2) {
            return Optional.empty();
        }

        @Override
        public Optional<SecsMessage> send(SecsMessage primary, int strm, int func, boolean wbit) {
            return Optional.empty();
        }

        @Override
        public boolean addSecsMessageReceiveListener(SecsMessageReceiveListener lstnr) {
            return true;
        }

        @Override
        public boolean removeSecsMessageReceiveListener(SecsMessageReceiveListener lstnr) {
            return true;
        }

        @Override
        public boolean addSecsLogListener(SecsLogListener lstnr) {
            return true;
        }

        @Override
        public boolean removeSecsLogListener(SecsLogListener lstnr) {
            return true;
        }

        @Override
        public boolean addSecsCommunicatableStateChangeListener(SecsCommunicatableStateChangeListener lstnr) {
            return true;
        }

        @Override
        public boolean removeSecsCommunicatableStateChangeListener(SecsCommunicatableStateChangeListener lstnr) {
            return true;
        }

        @Override
        public boolean addTrySendMessagePassThroughListener(SecsMessagePassThroughListener lstnr) {
            return true;
        }

        @Override
        public boolean removeTrySendMessagePassThroughListener(SecsMessagePassThroughListener lstnr) {
            return true;
        }

        @Override
        public boolean addSendedMessagePassThroughListener(SecsMessagePassThroughListener lstnr) {
            return true;
        }

        @Override
        public boolean removeSendedMessagePassThroughListener(SecsMessagePassThroughListener lstnr) {
            return true;
        }

        @Override
        public boolean addReceiveMessagePassThroughListener(SecsMessagePassThroughListener lstnr) {
            return true;
        }

        @Override
        public boolean removeReceiveMessagePassThroughListener(SecsMessagePassThroughListener lstnr) {
            return true;
        }

        @Override
        public void close() {
            /* 假通讯器：关了也没东西可关 */
        }
    }
}
