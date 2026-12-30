package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.lang.reflect.Proxy;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secs.SecsCommunicator;
import com.shimizukenta.secssim.core.event.EventPlan;
import com.shimizukenta.secssim.core.event.Trigger;
import com.shimizukenta.secssim.store.PlanExecutionRepository;

/**
 * 压测专用执行路径：唯一序号键不撞幂等、同步失败如实抛错记 FAILED、离线跳过不计 SENT。
 */
class PlanExecutorBurstTest {

    @Test
    void sameMillisecondTwoThousandItemsAllSentWithoutDedup() throws Exception {
        AtomicInteger sends = new AtomicInteger();
        SecsCommunicator comm = proxy((p, m, args) -> {
            if ("send".equals(m.getName()) && args != null && args.length >= 4) {
                sends.incrementAndGet();
            }
            return defaultValue(m.getReturnType());
        });
        List<PlanExecutionRepository.Execution> ledger = new CopyOnWriteArrayList<>();
        PlanExecutor executor = new PlanExecutor("dev-burst", new PlanExecutor.Sink() {
            @Override public void commit(PlanExecutionRepository.Execution execution) { ledger.add(execution); }
            @Override public void recordFire(String planId, boolean succeeded, String error) { }
        });
        EventPlan plan = new EventPlan("p", 2001, new Trigger.Periodic(60_000L, 0L));

        for (int i = 0; i < 2000; i++) {
            assertEquals(CeidBurstOutcome.SENT,
                    executor.burst(plan, "p", 2001, 1_700_000_000_000L, 9_000_000L + i,
                            new PlanExecutor.Dependencies(comm, true, (c, a) -> null, false)));
        }
        assertEquals(2000, sends.get(), "2000 次压测必须真发 2000 次，不能按 atMs 幂等去重");
        assertEquals(2000, ledger.size(), "每次压测一条台账");
        Set<String> keys = new HashSet<>();
        for (PlanExecutionRepository.Execution row : ledger) {
            keys.add(row.idempotencyKey());
            assertEquals("SENT", row.status());
        }
        assertEquals(2000, keys.size(), "幂等键两两不同");
    }

    @Test
    void offlineSkipsAndSendFailureThrowsWithoutCountingSent() throws Exception {
        List<PlanExecutionRepository.Execution> ledger = new CopyOnWriteArrayList<>();
        PlanExecutor executor = new PlanExecutor("dev-burst2", new PlanExecutor.Sink() {
            @Override public void commit(PlanExecutionRepository.Execution execution) { ledger.add(execution); }
            @Override public void recordFire(String planId, boolean succeeded, String error) { }
        });
        EventPlan plan = new EventPlan("p", 2001, new Trigger.Periodic(60_000L, 0L));
        SecsCommunicator failing = proxy((p, m, args) -> {
            if ("send".equals(m.getName())) {
                throw new IllegalStateException("socket closed");
            }
            return defaultValue(m.getReturnType());
        });

        assertEquals(CeidBurstOutcome.SKIPPED_OFFLINE,
                executor.burst(plan, "p", 2001, 1234L, 1L,
                        new PlanExecutor.Dependencies(failing, false, (c, a) -> null, false)));
        assertEquals("SKIPPED", ledger.get(0).status());

        assertThrows(IOException.class, () -> executor.burst(plan, "p", 2001, 1235L, 2L,
                new PlanExecutor.Dependencies(failing, true, (c, a) -> null, false)));
        assertEquals(2, ledger.size(), "同步失败也必须先记台账再抛给压测统计");
        assertTrue(ledger.stream().allMatch(row -> !row.idempotencyKey().isBlank()));
    }

    private static SecsCommunicator proxy(java.lang.reflect.InvocationHandler handler) {
        return (SecsCommunicator) Proxy.newProxyInstance(
                SecsCommunicator.class.getClassLoader(), new Class<?>[] {SecsCommunicator.class}, handler);
    }

    private static Object defaultValue(Class<?> type) {
        if (type == Optional.class) {
            return Optional.empty();
        }
        if (type == boolean.class) {
            return Boolean.FALSE;
        }
        if (type == int.class) {
            return 0;
        }
        if (type == long.class) {
            return 0L;
        }
        return null;
    }
}
