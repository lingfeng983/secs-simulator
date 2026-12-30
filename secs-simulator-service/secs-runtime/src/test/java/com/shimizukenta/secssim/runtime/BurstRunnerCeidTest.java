package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.secs.hsmsss.HsmsSsCommunicator;
import com.shimizukenta.secs.hsmsss.HsmsSsCommunicatorConfig;
import com.shimizukenta.secs.hsmsss.HsmsSsProtocol;
import com.shimizukenta.secssim.app.session.EquipmentControlState;
import com.shimizukenta.secssim.app.session.SessionManager;
import com.shimizukenta.secssim.app.session.SessionSpec;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;
import com.shimizukenta.secssim.runtime.session.DemoEquipment;
import com.shimizukenta.secssim.runtime.session.HsmsSessionRuntime;
import com.shimizukenta.secssim.testsupport.Await;

/**
 * 压测统计真实性回归（评审 P1-1）：
 * CEID 压测报 sent=N 时，链路上必须真的收到 N 条 S6F11；未上线时必须计 skipped 而不是 sent。
 */
class BurstRunnerCeidTest {

    @Test
    void ceidBurstSentMatchesRealFramesAndOfflineIsSkipped() throws Exception {
        int port = freePort();
        EquipmentSpec demo = DemoEquipment.twoChambers("DEMO-BURST", 10);
        CompilationResult compiled = EquipmentCompiler.compile(demo);
        SessionSpec spec = new SessionSpec("burst-ceid", true, "127.0.0.1", port, 10, 42L, demo);

        HsmsSessionRuntime session = new HsmsSessionRuntime(spec, compiled.equipment());
        SessionManager sessions = new SessionManager();
        sessions.register(session);
        BurstRunner runner = new BurstRunner(sessions, null);
        session.open();

        try (HsmsCommunicatorHolder client = openClient(port)) {
            AtomicInteger received = client.s6f11Count;
            Await.until("主机连上设备", 10_000, session::hasPeer);

            /* 1. 未上线（OFFLINE）：报 skippedOffline，sent 必须为 0，链路 0 帧 */
            String offlineResult = runAndWait(runner, session.id(),
                    "{\"kind\":\"ceid\",\"ceid\":2001,\"count\":50,\"intervalMs\":0}");
            JsonHub offlineJson = JsonHub.fromJson(offlineResult);
            assertEquals(0, offlineJson.get("sent").intValue(), "未上线不能把丢弃报成 sent: " + offlineResult);
            assertEquals(50, offlineJson.get("skipped").intValue(), offlineResult);
            assertEquals(50, offlineJson.get("skippedOffline").intValue(), offlineResult);
            assertEquals(0, received.get(), "OFFLINE 不应发出 S6F11");

            /* 2. 上线后连发 500 条（intervalMs=0，全部挤在同一毫秒/相邻毫秒） */
            assertTrue(session.setOnline(true), "已建链会话应可上线");
            Await.until("控制状态 ONLINE", 5_000, () -> session.controlState() == EquipmentControlState.ONLINE);

            String onlineResult = runAndWait(runner, session.id(),
                    "{\"kind\":\"ceid\",\"ceid\":2001,\"count\":500,\"intervalMs\":0}");
            JsonHub onlineJson = JsonHub.fromJson(onlineResult);
            int sent = onlineJson.get("sent").intValue();
            Await.until("500 条 S6F11 到达客户端", 10_000, () -> received.get() == sent);
            assertEquals(500, sent, "500 条都应发出，不能被同毫秒幂等吞掉: " + onlineResult);
            assertEquals(0, onlineJson.get("failed").intValue(), onlineResult);
            assertEquals(0, onlineJson.get("skipped").intValue(), onlineResult);
            assertEquals(500, received.get(), "报告 sent 必须等于链路真实收到的 S6F11 条数");
            assertTrue(onlineJson.get("latencyP50").doubleValue() >= 0.0, onlineResult);
        } finally {
            runner.close();
            session.close();
        }
    }

    private static String runAndWait(BurstRunner runner, String sessionId, String body) {
        String accepted = runner.burst(sessionId, body);
        assertTrue(accepted.contains("\"accepted\":true"), "压测应受理: " + accepted);
        java.util.concurrent.atomic.AtomicReference<String> result = new java.util.concurrent.atomic.AtomicReference<>();
        Await.until("压测结束", 15_000, () -> {
            String status = runner.burst(sessionId, "{\"status\":true}");
            JsonHub json = JsonHub.fromJson(status);
            if (json.get("running") != null && !json.get("running").booleanValue()) {
                result.set(status);
                return true;
            }
            return false;
        });
        return result.get();
    }

    private static HsmsCommunicatorHolder openClient(int port) throws Exception {
        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.protocol(HsmsSsProtocol.ACTIVE);
        config.socketAddress(new InetSocketAddress("127.0.0.1", port));
        config.deviceId(10);
        HsmsCommunicatorHolder holder = new HsmsCommunicatorHolder(config);
        holder.client.addSecsMessageReceiveListener(message -> {
            if (message.getStream() == 6 && message.getFunction() == 11) {
                holder.s6f11Count.incrementAndGet();
            }
        });
        holder.client.openAndWaitUntilCommunicating();
        return holder;
    }

    private static final class HsmsCommunicatorHolder implements AutoCloseable {
        final HsmsSsCommunicator client;
        final AtomicInteger s6f11Count = new AtomicInteger();

        HsmsCommunicatorHolder(HsmsSsCommunicatorConfig config) {
            this.client = HsmsSsCommunicator.newInstance(config);
        }

        @Override
        public void close() throws java.io.IOException {
            this.client.close();
        }
    }

    private static int freePort() throws Exception {
        try (ServerSocket socket = new ServerSocket(0)) {
            socket.setReuseAddress(true);
            return socket.getLocalPort();
        }
    }
}
