package com.shimizukenta.secssim.runtime.hostsim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.io.IOException;
import java.net.ServerSocket;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.store.HostRepository;

/**
 * P0-1：建链失败不得漏线程。
 *
 * <p>以前建链等待是一个局部线程，等的是无限期的
 * {@code openAndWaitUntilCommunicating()}：对端不可达时它永远挂在里头，
 * autoReconnect 每轮退避重试一次就多漏一条（一天上千条僵尸线程），
 * 而且这些线程还持有已关闭的连接。</p>
 *
 * <p>现在等待有确定终点（{@code CONNECT_TIMEOUT_MS}），失败时线程一定收得回来，
 * 现场表现也要能从线程名上查得到。</p>
 */
class HostSimulatorConnectLeakTest {

    @Test
    void failedConnectLeavesNoOpenerThreadBehind() throws Exception {
        int port = closedPort();
        HostSimulator sim = HostSimulator.fromView(
                new HostRepository.HostView("host-leak", "泄漏", "127.0.0.1", port, 1,
                        null, null, null, false, "", 1L, 0L, 0L),
                null);
        java.util.concurrent.atomic.AtomicReference<String> errorSeenAtPhaseChange =
                new java.util.concurrent.atomic.AtomicReference<>();
        sim.onPhase((id, phase) -> {
            if (phase == HostSimulator.HostLinkPhase.FAILED) {
                errorSeenAtPhaseChange.set(sim.lastError());
            }
        });

        assertThrows(IOException.class, sim::connect, "连不上必须抛 IOException");

        assertEquals(0, sim.liveOpenerCount(), "建链失败后不得留下等待通信建立的线程");
        assertEquals(0, openerThreads(), "不得残留 hostsim-connect-* 线程");
        assertEquals(HostSimulator.HostLinkPhase.FAILED, sim.phase(), "失败相位必须落到位");
        org.junit.jupiter.api.Assertions.assertFalse(sim.lastError().isBlank(),
                "失败原因必须写入 lastError（评审 P2-2）");
        org.junit.jupiter.api.Assertions.assertEquals(sim.lastError(), errorSeenAtPhaseChange.get(),
                "相位通知发出时 lastError 必须已写好，前端收到 SSE 立即拉取才能读到原因");
    }

    /** 当前存活的建链等待线程数（按线程名找，模拟现场排查手法）。 */
    private static int openerThreads() {
        int count = 0;
        for (Thread thread : Thread.getAllStackTraces().keySet()) {
            if (thread.getName().startsWith("hostsim-connect-") && thread.isAlive()) {
                count++;
            }
        }
        return count;
    }

    /** 借一个随即释放的端口：连它一定被拒。 */
    private static int closedPort() throws IOException {
        try (ServerSocket socket = new ServerSocket(0)) {
            return socket.getLocalPort();
        }
    }
}
