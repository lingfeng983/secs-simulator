package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.app.session.HsmsTimeouts;
import com.shimizukenta.secssim.app.session.SessionSpec;
import com.shimizukenta.secssim.app.session.SessionState;
import com.shimizukenta.secssim.app.session.TraceLimits;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;
import com.shimizukenta.secssim.runtime.session.DemoEquipment;
import com.shimizukenta.secssim.runtime.session.HsmsSessionRuntime;

/**
 * session 段按字段细分生效粒度（评审 P1-3）：超时/Trace 容量热应用，端口/Device ID 重建。
 */
class SessionHotSectionTest {

    @Test
    void onlyTimeoutsAndTraceAreHotInSessionSection() {
        String base = "{\"session\":{\"id\":\"a\",\"port\":15730,\"bindHost\":\"0.0.0.0\",\"deviceId\":0,"
                + "\"timeouts\":{\"t3\":45},\"trace\":{\"maxTraces\":2}}}";
        String t3Changed = "{\"session\":{\"id\":\"a\",\"port\":15730,\"bindHost\":\"0.0.0.0\",\"deviceId\":0,"
                + "\"timeouts\":{\"t3\":42},\"trace\":{\"maxTraces\":2}}}";
        String traceChanged = "{\"session\":{\"id\":\"b\",\"port\":15730,\"bindHost\":\"0.0.0.0\",\"deviceId\":0,"
                + "\"trace\":{\"maxTraces\":6}}}";
        String portChanged = "{\"session\":{\"id\":\"a\",\"port\":15731,\"bindHost\":\"0.0.0.0\",\"deviceId\":0,"
                + "\"timeouts\":{\"t3\":45},\"trace\":{\"maxTraces\":2}}}";
        String deviceIdChanged = "{\"session\":{\"id\":\"a\",\"port\":15730,\"bindHost\":\"0.0.0.0\",\"deviceId\":7,"
                + "\"timeouts\":{\"t3\":45},\"trace\":{\"maxTraces\":2}}}";

        assertTrue(ConfigSectionPatcher.sessionHotOnly(base, t3Changed), "改 T3 不应断链");
        assertTrue(ConfigSectionPatcher.sessionHotOnly(base, traceChanged), "改 Trace 容量或 id 不应断链");
        assertFalse(ConfigSectionPatcher.sessionHotOnly(base, portChanged), "改端口必须重建");
        assertFalse(ConfigSectionPatcher.sessionHotOnly(base, deviceIdChanged), "改 Device ID 必须重建");
    }

    @Test
    void applySessionHotUpdatesTimeoutsAndKeepsSessionOpen() throws Exception {
        EquipmentSpec demo = DemoEquipment.twoChambers("HOT-SESSION", 10);
        CompilationResult compiled = EquipmentCompiler.compile(demo);
        SessionSpec spec = new SessionSpec("hot-session", true, "127.0.0.1", 0, 10, 42L, demo,
                new HsmsTimeouts(45.0, null, null, null, null));
        HsmsSessionRuntime session = new HsmsSessionRuntime(spec, compiled.equipment());
        session.open();
        try {
            session.applySessionHot(new HsmsTimeouts(12.5, 8.0, null, null, 3.0),
                    new TraceLimits(4, 20));
            assertEquals(SessionState.OPEN, session.state(), "热更新超时后端口监听保持 OPEN");
            assertEquals(12.5, session.sessionSpec().timeouts().t3());
            assertEquals(8.0, session.sessionSpec().timeouts().t5());
            assertEquals(4, session.sessionSpec().traceLimits().maxTracesOrDefault());
        } finally {
            session.close();
        }
    }
}
