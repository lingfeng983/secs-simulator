package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

/**
 * 声明的操作者名字的规整规则。
 *
 * <p>名字会原样写进审计行，所以不能带控制字符（会把行里的分隔符顶乱）、
 * 不能一串空白、也不能长到把一行挤爆。</p>
 */
class ActorNameTest {

    @Test
    void nullAndBlankAreEmpty() {
        assertEquals("", HttpSupport.normalizeActor(null));
        assertEquals("", HttpSupport.normalizeActor(""));
        assertEquals("", HttpSupport.normalizeActor("   "));
    }

    @Test
    void surroundingAndRepeatedSpacesCollapse() {
        assertEquals("张三 四", HttpSupport.normalizeActor("  张三   四  "));
    }

    @Test
    void controlCharactersAreDropped() {
        assertEquals("张三", HttpSupport.normalizeActor("张三\n"));
    }

    @Test
    void overlongNamesAreTruncated() {
        assertEquals("x".repeat(40), HttpSupport.normalizeActor("x".repeat(60)));
        assertEquals("x".repeat(40), HttpSupport.normalizeActor("x".repeat(40)));
    }
}
