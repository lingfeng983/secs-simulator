package com.shimizukenta.secssim.cli;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.ServerSocket;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.secssim.app.event.EventBus;
import com.shimizukenta.secssim.app.event.MessageEvent;
import com.shimizukenta.secssim.app.session.Secs1Options;
import com.shimizukenta.secssim.app.session.SessionProtocol;
import com.shimizukenta.secssim.app.session.SessionSpec;
import com.shimizukenta.secssim.app.session.TraceLimits;
import com.shimizukenta.secssim.app.session.HsmsTimeouts;
import com.shimizukenta.secssim.core.ManualEngineClock;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;
import com.shimizukenta.secssim.runtime.hostsim.HostSimulator;
import com.shimizukenta.secssim.runtime.session.DemoEquipment;
import com.shimizukenta.secssim.runtime.session.HsmsSessionRuntime;
import com.shimizukenta.secssim.store.HostRepository;

/**
 * SECS-I over TCP（SEMI E4）端到端：设备被动监听，主机主动连上去，报文能来回。
 *
 * <p>验的是「协议真的接进运行时了」——设备侧走 {@code secs1-tcp} 的接收器、
 * 主机侧走 {@code secs1-tcp} 的连接器，一次 S1F1 → S1F2 能走完
 * ENQ/EOT/ACK 握手、10 字节头与分块校验和，且报文进了事件流。</p>
 */
class Secs1OverTcpTest {

    @Test
    @Timeout(60)
    void deviceAndHostExchangeMessagesOverSecs1() throws Exception {
        int port = freePort();
        EquipmentSpec demo = DemoEquipment.twoChambers("DEMO-01", 10);
        CompilationResult compiled = EquipmentCompiler.compile(demo);
        SessionSpec spec = new SessionSpec("secs1-dev", true, "127.0.0.1", port, 10, 1L, demo,
                HsmsTimeouts.DEFAULTS, TraceLimits.DEFAULTS, SessionProtocol.SECS1_TCP,
                Secs1Options.DEFAULTS);
        HsmsSessionRuntime device = new HsmsSessionRuntime(spec, compiled.equipment(),
                new ManualEngineClock(0L));

        EventBus bus = new EventBus();
        /* 事件总线在收发线程上异步投递：用写时复制列表，轮询与断言期间不会被并发写打断 */
        List<MessageEvent> events = new CopyOnWriteArrayList<>();
        bus.subscribe(events::add);
        device.eventBus(bus);
        device.open();

        HostSimulator host = null;
        try {
            host = HostSimulator.fromView(secs1HostView("host-s1", port), bus);
            host.connect();
            SessionTestSupport.awaitPeer(device);

            JsonHub reply = JsonHub.fromJson(host.sendSml("S1F1 W."));
            assertTrue(reply.get("ok").booleanValue(), "SECS-I 主机发送失败: " + reply.toJson());
            assertEquals(2, reply.get("replyFunction").intValue(), "应收到 S1F2 应答");

            /* 三个视角事件都是异步落到总线上的，且先后顺序不固定（主机侧 S1F2 可能先于
             * 设备侧 S1F1 发布）：等到三个条件全部到齐再断言，避免只等到任意一条 S1F2
             * 就提前检查而偶发失败。 */
            com.shimizukenta.secssim.testsupport.Await.until("SECS-I 双视角 S1F1/S1F2 事件到齐", 5_000,
                    () -> events.stream().anyMatch(e ->
                                    "device".equals(e.perspective()) && e.stream() == 1 && e.function() == 1)
                            && events.stream().anyMatch(e ->
                                    "device".equals(e.perspective()) && e.stream() == 1 && e.function() == 2)
                            && events.stream().anyMatch(e ->
                                    "host".equals(e.perspective()) && "host-s1".equals(e.hostId())));
            assertTrue(events.stream().anyMatch(e ->
                            "device".equals(e.perspective()) && e.stream() == 1 && e.function() == 1),
                    () -> "设备侧没看到主机发来的 S1F1: " + describe(events));
            assertTrue(events.stream().anyMatch(e ->
                            "device".equals(e.perspective()) && e.stream() == 1 && e.function() == 2),
                    () -> "设备侧没看到自己回的 S1F2: " + describe(events));
            assertTrue(events.stream().anyMatch(e ->
                            "host".equals(e.perspective()) && "host-s1".equals(e.hostId())),
                    () -> "主机视角的报文没有带 hostId: " + describe(events));
        } finally {
            if (host != null) {
                host.close();
            }
            device.close();
        }
    }

    /** 一台 SECS-I 主机实例的持久行（协议列 = secs1-tcp）。 */
    private static HostRepository.HostView secs1HostView(String hostId, int port) {
        return new HostRepository.HostView(hostId, "SECS-I 主机", "127.0.0.1", port, 10,
                "{}", "{}", "{}", false, "", 1L, 1L, 1L, "secs1-tcp");
    }

    private static String describe(List<MessageEvent> events) {
        StringBuilder sb = new StringBuilder();
        synchronized (events) {
            for (MessageEvent event : events) {
                sb.append('[').append(event.perspective()).append('|').append(event.hostId())
                        .append('|').append(event.sessionId()).append(']')
                        .append(event.direction()).append(' ').append(event.sf()).append("; ");
            }
        }
        return sb.toString();
    }

    private static int freePort() throws Exception {
        try (ServerSocket socket = new ServerSocket(0)) {
            socket.setReuseAddress(true);
            return socket.getLocalPort();
        }
    }
}
