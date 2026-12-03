package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.app.session.SessionState;
import com.shimizukenta.secssim.core.ManualEngineClock;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;

/**
 * P1-5：断链不等于销毁。
 *
 * <p>{@code disconnect()} 只断链：模型 / 值来源 / 编排 / 钉值 / 计划启用态全留在
 * 对象里，{@code reconnect()} 之后原样恢复。以前断链也标成 {@code CLOSED}，
 * 调用方分不清"还能不能重连"和"已经销毁"，界面上的按钮也就跟着错。</p>
 */
class SessionDisconnectStateTest {

    @Test
    void disconnectMarksTheSessionDisconnectedNotClosed() throws Exception {
        HsmsSessionRuntime session = runtime(new ManualEngineClock(0L), "disc-1", "V1");
        try {
            session.open();
            assertEquals(SessionState.OPEN, session.state());

            session.disconnect();

            assertEquals(SessionState.DISCONNECTED, session.state(),
                    "只断链 ≠ 已销毁：会话对象还能复用");
        } finally {
            session.close();
        }
    }

    @Test
    void closeMarksTheSessionClosed() throws Exception {
        HsmsSessionRuntime session = runtime(new ManualEngineClock(0L), "disc-2", "V1");
        session.open();
        session.close();

        assertEquals(SessionState.CLOSED, session.state(), "close() 才是销毁");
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
}
