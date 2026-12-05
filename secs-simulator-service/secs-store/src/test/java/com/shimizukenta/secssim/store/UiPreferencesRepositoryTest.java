package com.shimizukenta.secssim.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

/**
 * 界面偏好仓储：区域分组落 config.db、覆盖写、重开后仍在。
 *
 * <p>cleanup=NEVER 的原因同 {@link DbTest}：SQLite 原生库被 JVM 持有，文件删不掉。</p>
 */
class UiPreferencesRepositoryTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    @Test
    void regionsStartEmptyAndSurviveReopen() {
        String json = "{\"names\":[\"Default\",\"产线A\"],\"devices\":{\"line1.json\":\"产线A\"},"
                + "\"hosts\":{}}";
        try (Db db = Db.open(this.workDir)) {
            UiPreferencesRepository repository = new UiPreferencesRepository(db);
            assertNull(repository.regionsJson(), "没保存过时不能造一份假的出来");
            repository.saveRegionsJson(json);
            assertEquals(json, repository.regionsJson());
        }
        /* 重新打开（模拟重启）：偏好与设备配置同库，不该丢 */
        try (Db db = Db.open(this.workDir)) {
            assertEquals(json, new UiPreferencesRepository(db).regionsJson());
        }
    }

    @Test
    void savingAgainOverwritesWithoutDuplicateRows() throws Exception {
        try (Db db = Db.open(this.workDir)) {
            UiPreferencesRepository repository = new UiPreferencesRepository(db);
            repository.saveRegionsJson("{\"names\":[\"Default\"]}");
            repository.saveRegionsJson("{\"names\":[\"Default\",\"产线B\"]}");

            assertEquals("{\"names\":[\"Default\",\"产线B\"]}", repository.regionsJson());
            assertEquals(1, rowsOf(db), "同一个键只能有一行");
        }
    }

    private static int rowsOf(Db db) throws Exception {
        try (Connection connection = db.readConfig();
             PreparedStatement st = connection.prepareStatement(
                     "SELECT COUNT(*) FROM ui_preference WHERE key=?");
             ) {
            st.setString(1, UiPreferencesRepository.REGIONS_KEY);
            try (ResultSet rs = st.executeQuery()) {
                assertTrue(rs.next());
                return rs.getInt(1);
            }
        }
    }
}
