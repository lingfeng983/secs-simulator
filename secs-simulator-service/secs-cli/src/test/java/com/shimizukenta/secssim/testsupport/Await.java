package com.shimizukenta.secssim.testsupport;

import java.util.function.BooleanSupplier;

/**
 * 测试等待助手：用条件轮询替代裸 {@code Thread.sleep} 固定等待，
 * 条件满足即返回，超时给出可读失败信息（不是静默继续）。
 */
public final class Await {

    private static final long DEFAULT_POLL_MS = 10L;

    private Await() {
    }

    public static void until(String what, long timeoutMs, BooleanSupplier condition) {
        until(what, timeoutMs, DEFAULT_POLL_MS, condition);
    }

    public static void until(String what, long timeoutMs, long pollMs, BooleanSupplier condition) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (!condition.getAsBoolean()) {
            if (System.currentTimeMillis() >= deadline) {
                throw new AssertionError("等待超时（" + timeoutMs + "ms）：" + what);
            }
            try {
                Thread.sleep(Math.max(1L, pollMs));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError("等待被中断：" + what, e);
            }
        }
    }
}
