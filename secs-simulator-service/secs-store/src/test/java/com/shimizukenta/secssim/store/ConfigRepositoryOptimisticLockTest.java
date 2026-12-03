package com.shimizukenta.secssim.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

/**
 * P1-59：updated_at 是并发基准（If-Match），必须严格递增。
 *
 * <p>原来的写法直接写 {@code System.currentTimeMillis()}。毫秒粒度下，同一毫秒里的
 * 两次写入会拿到<b>同一个值</b>：客户端在第一次写入后读到的 updated_at 与第二次
 * 写入后的相同，它手里的 If-Match 依然「匹配」，于是第二次写入被乐观锁当成没冲突
 * 而直接覆盖——同一毫秒内的并发编辑会静默丢数据。</p>
 */
class ConfigRepositoryOptimisticLockTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    private static final String BODY_V1 = "{\"schemaVersion\":6,\"session\":{\"id\":\"a\"}}";

    /**
     * 连续写入时 updated_at 必须一次比一次大。
     *
     * <p>写入很快（毫秒级），几百次连续写入必然有若干次落在同一毫秒里；旧实现
     * 会在这些对上给出相同的值，断言随即失败。</p>
     */
    @Test
    @DisplayName("updated_at is strictly increasing across rapid writes")
    void updatedAtIsStrictlyIncreasingAcrossRapidWrites() throws Exception {
        try (Db db = Db.open(this.workDir)) {
            ConfigRepository repo = new ConfigRepository(db);
            repo.createDevice("line1", "etch", BODY_V1, true, "test");

            long previous = updatedAtOf(db, "line1");

            for (int i = 0; i < 200; i++) {
                repo.saveDocument("line1", BODY_V1 + " /*" + i + "*/", null, "test", "");

                long current = updatedAtOf(db, "line1");

                assertTrue(current > previous,
                        "第 " + i + " 次写入的 updated_at 必须严格变大（previous=" + previous
                                + ", current=" + current + "）：同一毫秒的两次写入必须能区分开");
                previous = current;
            }
        }
    }

    /**
     * 拿着旧基准（If-Match）保存必须冲突，哪怕中间那次写入发生在同一毫秒。
     */
    @Test
    @DisplayName("a stale If-Match is rejected after another write")
    void staleIfMatchIsRejectedAfterAnotherWrite() throws Exception {
        try (Db db = Db.open(this.workDir)) {
            ConfigRepository repo = new ConfigRepository(db);
            repo.createDevice("line1", "etch", BODY_V1, true, "test");

            long stale = updatedAtOf(db, "line1");

            /* 另一个编辑会话先提交 */
            repo.saveDocument("line1", BODY_V1 + " /*other*/", null, "other", "别人的改动");

            StoreException error = assertThrows(StoreException.class,
                    () -> repo.saveDocument("line1", BODY_V1 + " /*mine*/", null, stale, "test", ""),
                    "拿旧 updated_at 保存必须报冲突，不能静默覆盖别人的改动");
            assertEquals(StoreException.Kind.CONFLICT, error.kind());
        }
    }

    /**
     * updateConstants（S2F15 常量回写）同样必须让 updated_at 严格递增。
     */
    @Test
    @DisplayName("updateConstants also moves updated_at forward")
    void updateConstantsMovesUpdatedAtForward() throws Exception {
        try (Db db = Db.open(this.workDir)) {
            ConfigRepository repo = new ConfigRepository(db);
            repo.createDevice("line1", "etch", BODY_V1, true, "test");

            long before = updatedAtOf(db, "line1");

            repo.updateConstants("line1", BODY_V1 + " /*constants*/", "device");

            long after = updatedAtOf(db, "line1");

            assertTrue(after > before,
                    "常量回写后 updated_at 必须变大（before=" + before + ", after=" + after + "）");
        }
    }

    /** 读设备正文当前的 updated_at。 */
    private static long updatedAtOf(Db db, String key) throws SQLException {
        try (Connection connection = db.readConfig();
             PreparedStatement st = connection.prepareStatement(
                     "SELECT updated_at FROM config_document WHERE device_id="
                             + "(SELECT id FROM device WHERE name=? AND deleted_at IS NULL)")) {
            st.setString(1, key);
            try (ResultSet rs = st.executeQuery()) {
                assertTrue(rs.next(), "设备正文必须存在");
                return rs.getLong(1);
            }
        }
    }
}
