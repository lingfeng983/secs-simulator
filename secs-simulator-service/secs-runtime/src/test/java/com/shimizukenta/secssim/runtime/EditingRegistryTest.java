package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

/**
 * 编辑占用登记表：声明续期、过期自动消失、同一台设备允许多人。
 *
 * <p>这是协作提示而不是锁，所以要验的恰恰是「它不会拦住任何人」：
 * 两个人同时声明同一台设备都在表里，撤销只撤自己那条。</p>
 */
class EditingRegistryTest {

    @Test
    void claimKeepsTheFirstSinceAndRenewsExpiry() {
        EditingRegistry registry = new EditingRegistry();

        EditingRegistry.Entry first = registry.claim("demo-etch.json", "张三", 1_000L);
        EditingRegistry.Entry second = registry.claim("demo-etch.json", "张三", 20_000L);

        assertEquals("demo-etch", first.device(), "配置名要规整成 stem，清单与配置页才对得上");
        assertEquals(1_000L, second.since(), "续期不改变「从什么时候开始编辑」");
        assertEquals(20_000L + EditingRegistry.TTL_MS, second.expiresAt());
        assertEquals(1, registry.list(20_000L).size());
    }

    @Test
    void expiredClaimsDisappearWithoutAnyoneCleaningUp() {
        EditingRegistry registry = new EditingRegistry();
        registry.claim("demo-etch", "张三", 1_000L);

        assertTrue(registry.list(1_000L + EditingRegistry.TTL_MS).isEmpty(), "过期的声明不该再出现在清单里");
        assertTrue(registry.list(1_000L + EditingRegistry.TTL_MS + 1).isEmpty());
        /* 过期之后重新声明：since 从新的时刻算起 */
        assertEquals(99_000L, registry.claim("demo-etch", "张三", 99_000L).since());
    }

    @Test
    void twoPeopleEditingTheSameDeviceBothShowUp() {
        EditingRegistry registry = new EditingRegistry();
        registry.claim("demo-etch", "张三", 1_000L);
        registry.claim("demo-etch", "李四", 2_000L);

        List<EditingRegistry.Entry> entries = registry.list(2_000L);

        assertEquals(2, entries.size());
        assertEquals(List.of("张三", "李四"), entries.stream().map(EditingRegistry.Entry::actor).toList());
    }

    @Test
    void releaseOnlyRemovesTheCallersOwnClaim() {
        EditingRegistry registry = new EditingRegistry();
        registry.claim("demo-etch", "张三", 1_000L);
        registry.claim("demo-etch", "李四", 2_000L);

        assertTrue(registry.release("demo-etch.json", "张三"));
        assertEquals(List.of("李四"), registry.list(2_000L).stream()
                .map(EditingRegistry.Entry::actor).toList());
        assertFalse(registry.release("demo-etch", "张三"), "重复撤销无害，但也不该报成功");
    }

    @Test
    void blankActorIsRecordedAsLocal() {
        EditingRegistry registry = new EditingRegistry();

        assertEquals("local", registry.claim("demo-etch", "  ", 1_000L).actor());
    }

    @Test
    void jsonShapes() {
        EditingRegistry registry = new EditingRegistry();
        registry.claim("demo-etch.json", "张三", 1_000L);

        assertEquals("{\"items\":[{\"device\":\"demo-etch\",\"actor\":\"张三\",\"since\":1000,\"expiresAt\":"
                + (1_000L + EditingRegistry.TTL_MS) + "}]}", registry.listJson(1_000L));
        assertTrue(registry.claimJson("demo-cvd", "李四", 2_000L)
                .startsWith("{\"ok\":true,\"device\":\"demo-cvd\",\"actor\":\"李四\""));
        assertEquals("{\"items\":[]}", new EditingRegistry().listJson(0L));
    }
}
