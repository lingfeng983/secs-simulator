package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.core.curve.Rng;

/**
 * P1-11：调度器的读路径必须与写路径共用同一把锁。
 *
 * <p>写方法（换表 / 启停计划）都是 {@code synchronized}，读方法以前不是。
 * 换表的过程里会先改 {@code disabledPlans} 再改 {@code schedule}，两者之间
 * 读到的就是"新表 + 旧禁用集"这种半截状态：界面上一条刚被停掉的计划还在跑，
 * 或者刚加的计划在预览里看不见。</p>
 *
 * <p>这里不靠"跑够多次总能撞上"来验证，直接验证锁本身：拿着调度器的监视器时，
 * 读方法必须进不来。</p>
 */
class EventSchedulerAtomicReadTest {

    @Test
    void previewScheduleSharesTheMonitorWithTheWritePath() throws Exception {
        EventScheduler scheduler = scheduler();
        assertBlockedWhileMonitorHeld(scheduler, scheduler::previewSchedule);
    }

    @Test
    void findPlanSharesTheMonitorWithTheWritePath() throws Exception {
        EventScheduler scheduler = scheduler();
        assertBlockedWhileMonitorHeld(scheduler, () -> scheduler.findPlan("p1"));
    }

    @Test
    void isDisabledSharesTheMonitorWithTheWritePath() throws Exception {
        EventScheduler scheduler = scheduler();
        assertBlockedWhileMonitorHeld(scheduler, () -> scheduler.isDisabled("p1"));
    }

    @Test
    void eventsJsonSharesTheMonitorWithTheWritePath() throws Exception {
        EventScheduler scheduler = scheduler();
        assertBlockedWhileMonitorHeld(scheduler, () -> scheduler.eventsJson(ceid -> ""));
    }

    @Test
    void nextFireAtSharesTheMonitorWithTheWritePath() throws Exception {
        EventScheduler scheduler = scheduler();
        assertBlockedWhileMonitorHeld(scheduler, () -> scheduler.nextFireAt("p1"));
    }

    @Test
    void anchorsViewSharesTheMonitorWithTheWritePath() throws Exception {
        EventScheduler scheduler = scheduler();
        assertBlockedWhileMonitorHeld(scheduler, scheduler::anchorsView);
    }

    /* ---------- helpers ---------- */

    private static EventScheduler scheduler() {
        return new EventScheduler(new Rng(1L), new SessionRateGate(),
                () -> 0L, () -> null, () -> false, (ceid, planId) -> { });
    }

    /**
     * 拿着调度器的监视器时，读方法必须进不来（说明它和写方法共用同一把锁）。
     *
     * @param scheduler 调度器
     * @param action    要验证的读动作
     * @throws Exception 线程异常
     */
    private static void assertBlockedWhileMonitorHeld(EventScheduler scheduler, Runnable action)
            throws Exception {
        AtomicBoolean returned = new AtomicBoolean(false);
        java.util.concurrent.CountDownLatch started = new java.util.concurrent.CountDownLatch(1);
        Thread reader = new Thread(() -> {
            started.countDown();
            action.run();
            returned.set(true);
        }, "test-event-reader");

        synchronized (scheduler) {
            reader.start();
            try {
                assertTrue(started.await(2, java.util.concurrent.TimeUnit.SECONDS), "读线程应已启动");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError("等待读线程启动被中断", e);
            }
            /* 等读线程真的卡在监视器上（BLOCKED），而不是赌固定 200ms 调度窗口 */
            com.shimizukenta.secssim.testsupport.Await.until("读线程阻塞在调度器监视器上", 2_000,
                    () -> reader.getState() == Thread.State.BLOCKED);
            assertFalse(returned.get(), "读路径必须与写路径共用同一把锁");
        }

        reader.join(5_000L);
        assertTrue(returned.get(), "拿到锁之后读路径必须能返回");
    }
}
