package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.LinkedHashSet;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.shimizukenta.jsonhub.JsonHub;

/**
 * 批量同步配置的两个纯逻辑：端口分配与正文改写。
 *
 * <p>批量接口的行为验证靠 HTTP 层，这里只盯住最容易出错、又不需要整台设备
 * 跑起来的两个点：端口不能撞已有配置，改写只能动身份字段。</p>
 */
class DeviceBatchActionsTest {

    @Test
    void nextFreePortSkipsUsedPorts() {
        Set<Integer> used = new LinkedHashSet<>(Set.of(5100, 5101, 5102));

        assertEquals(5103, DeviceBatchActions.nextFreePort(used, 5100));
        /* 游标之前空着的端口不跳回去用：批量同步按给定起点往上排 */
        assertEquals(1, DeviceBatchActions.nextFreePort(used, 1));
        assertEquals(5200, DeviceBatchActions.nextFreePort(used, 5200));
    }

    @Test
    void nextFreePortExhaustedMeansNoPort() {
        Set<Integer> used = new LinkedHashSet<>();
        for (int port = 65_534; port <= 65_535; port++) {
            used.add(port);
        }

        assertEquals(-1, DeviceBatchActions.nextFreePort(used, 65_534));
    }

    @Test
    void rewriteKeepsEverythingButIdentityFields() {
        String text = """
                {"schemaVersion":4,
                 "session":{"id":"old","passive":true,"bindHost":"127.0.0.1","port":5000,"deviceId":0},
                 "equipment":{"name":"old-name","units":[]},
                 "events":{"plans":[]}}
                """;

        String rewritten = ConfigStore.rewriteConnection(text, "ses_new", "新设备", 5200,
                "127.0.0.1", true, 7);
        JsonHub root = JsonHub.fromJson(rewritten);
        JsonHub session = root.get("session");
        JsonHub equipment = root.get("equipment");

        assertEquals("ses_new", session.get("id").optionalString().orElseThrow());
        assertEquals(5200, session.get("port").optionalInt().orElseThrow());
        assertEquals(7, session.get("deviceId").optionalInt().orElseThrow());
        /* bindHost / passive 用调用方给的值（批量同步同步的是身份，不是监听方式） */
        assertEquals("127.0.0.1", session.get("bindHost").optionalString().orElseThrow());
        assertTrue(session.get("passive").optionalBoolean().orElseThrow());
        assertEquals("新设备", equipment.get("name").optionalString().orElseThrow());
        /* 其它段原样保留 */
        assertTrue(equipment.containsKey("units"));
        assertTrue(root.containsKey("events"));
        assertFalse(rewritten.contains("\"old\""));
    }
}
