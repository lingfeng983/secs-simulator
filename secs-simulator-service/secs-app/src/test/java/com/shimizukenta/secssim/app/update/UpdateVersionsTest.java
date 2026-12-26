package com.shimizukenta.secssim.app.update;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/**
 * 版本号比较：远程更新只看"最新发布是否比当前新"。
 */
class UpdateVersionsTest {

    @Test
    void normalizeStripsPrefixAndWhitespace() {
        assertEquals("3.7.1", UpdateVersions.normalize(" v3.7.1 "));
        assertEquals("3.7.1", UpdateVersions.normalize("V3.7.1"));
        assertEquals("3.7.1", UpdateVersions.normalize("3.7.1"));
        assertEquals("", UpdateVersions.normalize(null));
    }

    @Test
    void comparesNumericSegments() {
        assertTrue(UpdateVersions.compare("3.8.0", "3.7.1") > 0);
        assertTrue(UpdateVersions.compare("3.7.1", "3.7.0") > 0);
        assertTrue(UpdateVersions.compare("3.7.0", "3.7.1") < 0);
        assertTrue(UpdateVersions.compare("v3.10.0", "3.9.9") > 0);
        assertTrue(UpdateVersions.compare("3.7", "3.7.0") == 0);
        assertTrue(UpdateVersions.compare("3.7.1", "3.7.1") == 0);
    }

    @Test
    void prereleaseIsOlderThanRelease() {
        assertTrue(UpdateVersions.compare("3.7.1-rc1", "3.7.1") < 0);
        assertTrue(UpdateVersions.compare("3.7.1", "3.7.1-rc1") > 0);
        assertTrue(UpdateVersions.compare("3.8.0-rc1", "3.7.1") > 0);
        assertTrue(UpdateVersions.compare("3.7.1-rc2", "3.7.1-rc1") > 0);
        assertTrue(UpdateVersions.compare("3.7.1-beta", "3.7.1-rc1") < 0);
        assertTrue(UpdateVersions.compare("3.7.1-rc1", "3.7.1-rc1") == 0);
    }

    @Test
    void unparseableSegmentsFallBackToZero() {
        assertEquals(0, UpdateVersions.compare("dev", "0"));
        assertTrue(UpdateVersions.compare("3.7.x", "3.7.1") < 0);
    }
}
