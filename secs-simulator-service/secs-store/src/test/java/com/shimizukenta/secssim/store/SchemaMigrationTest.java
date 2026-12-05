package com.shimizukenta.secssim.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

/**
 * 增量迁移：低版本库逐级升级、迁移失败整体回滚（可重入）、
 * 迁移不可行时按 {@code --allow-schema-reset} 兜底重建、库比程序新时绝不降级。
 *
 * <p>生产清单里的迁移随 {@link Schema#VERSION} 增长；这里大多走包内的
 * 「指定迁移清单」重载来构造旧库场景，验证的是框架本身。</p>
 */
class SchemaMigrationTest {

    /* 不自动清理：SQLite 原生库释放到 native/ 后被 JVM 持有，Windows 上删不掉 */
    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    /** 造一个旧版本库：meta 记版本，并留一张只有旧结构才有的表与一行数据。 */
    private void seed(Path dbFile, int version) throws Exception {
        try (Connection connection = open(dbFile);
             Statement st = connection.createStatement()) {
            st.executeUpdate("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
            st.executeUpdate("INSERT INTO meta(key, value) VALUES('schema_version', '" + version + "')");
            st.executeUpdate("CREATE TABLE legacy_marker (v INTEGER NOT NULL)");
            st.executeUpdate("INSERT INTO legacy_marker (v) VALUES (7)");
        }
    }

    @Test
    void singleStepMigrationUpgradesVersionAndKeepsData() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION - 1);

        try (Connection connection = open(dbFile)) {
            Path backup = Schema.apply(connection, true, dbFile, false, List.of(
                    new Schema.Migration(Schema.VERSION - 1, List.of(
                            "ALTER TABLE legacy_marker ADD COLUMN note TEXT NOT NULL DEFAULT ''",
                            "UPDATE legacy_marker SET note='migrated'"))));
            assertEquals(null, backup, "迁移成功不该产生备份");
            assertEquals(Schema.VERSION, Schema.readVersion(connection));
            assertTrue(tableExists(connection, "legacy_marker"), "旧数据不该被清掉");
            assertEquals("migrated", textOf(connection, "SELECT note FROM legacy_marker"));
        }
        assertFalse(hasBackupFile(), "迁移成功不该产生备份文件");
    }

    @Test
    void multiStepMigrationRunsEachLevelInOrder() throws Exception {
        Path dbFile = this.workDir.resolve("runtime.db").toAbsolutePath();
        /* 从倒数两级起步：链条必须覆盖 v(VERSION-2)→v(VERSION-1)→v(VERSION) */
        int first = Schema.VERSION - 2;
        seed(dbFile, first);

        List<Schema.Migration> migrations = List.of(
                /* 清单故意倒序：查找按 from 匹配，不依赖列表顺序 */
                new Schema.Migration(first + 1, List.of("CREATE TABLE IF NOT EXISTS step_two (x INTEGER)")),
                new Schema.Migration(first, List.of("CREATE TABLE IF NOT EXISTS step_one (x INTEGER)")));

        try (Connection connection = open(dbFile)) {
            Schema.apply(connection, false, dbFile, false, migrations);
            assertEquals(Schema.VERSION, Schema.readVersion(connection));
            assertTrue(tableExists(connection, "step_one"));
            assertTrue(tableExists(connection, "step_two"));
            assertTrue(tableExists(connection, "legacy_marker"));
        }
    }

    @Test
    void failedMigrationRollsBackWholeChainAndKeepsVersion() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION - 1);

        List<Schema.Migration> broken = List.of(new Schema.Migration(Schema.VERSION - 1, List.of(
                "CREATE TABLE half_done (x INTEGER NOT NULL)",
                "INSERT INTO half_done (x) VALUES (1)",
                "ALTER TABLE missing_table ADD COLUMN y TEXT")));

        try (Connection connection = open(dbFile)) {
            IllegalStateException e = assertThrows(IllegalStateException.class,
                    () -> Schema.apply(connection, true, dbFile, false, broken));
            assertTrue(e.getMessage().contains("v" + (Schema.VERSION - 1)), e.getMessage());
            assertTrue(e.getMessage().contains("--allow-schema-reset"), e.getMessage());
            assertTrue(e.getCause() instanceof SQLException, String.valueOf(e.getCause()));

            /* 前面成功的语句也必须一起回滚：不能留下半迁移的结构 */
            assertEquals(Schema.VERSION - 1, Schema.readVersion(connection));
            assertFalse(tableExists(connection, "half_done"), "同一事务里的建表必须被回滚");
            assertTrue(tableExists(connection, "legacy_marker"));
            assertEquals("7", textOf(connection, "SELECT v FROM legacy_marker"));
        }
        assertFalse(hasBackupFile(), "未授权重建时不该产生备份");
    }

    @Test
    void failedMigrationWithAllowResetFallsBackToBackupAndRebuild() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION - 1);

        List<Schema.Migration> broken = List.of(new Schema.Migration(Schema.VERSION - 1,
                List.of("ALTER TABLE missing_table ADD COLUMN y TEXT")));

        try (Connection connection = open(dbFile)) {
            Path backup = Schema.apply(connection, true, dbFile, true, broken);
            assertNotNull(backup, "兜底重建前必须先备份");
            assertTrue(Files.exists(backup), "备份文件应真实存在: " + backup);
            assertEquals(Schema.VERSION, Schema.readVersion(connection));
            assertFalse(tableExists(connection, "legacy_marker"), "重建应清掉旧结构");
        }
        assertTrue(hasBackupFile());
    }

    @Test
    void missingMigrationPathRefusesWithResetHint() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION - 1);

        try (Connection connection = open(dbFile)) {
            IllegalStateException e = assertThrows(IllegalStateException.class,
                    () -> Schema.apply(connection, true, dbFile, false, List.of()));
            assertTrue(e.getMessage().contains("缺少"), e.getMessage());
            assertTrue(e.getMessage().contains("--allow-schema-reset"), e.getMessage());

            assertEquals(Schema.VERSION - 1, Schema.readVersion(connection));
            assertEquals("7", textOf(connection, "SELECT v FROM legacy_marker"));
        }
        assertFalse(hasBackupFile());
    }

    @Test
    void migrationIsReentrantAfterFailure() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION - 1);

        List<Schema.Migration> broken = List.of(new Schema.Migration(Schema.VERSION - 1, List.of(
                "CREATE TABLE half_done (x INTEGER NOT NULL)",
                "ALTER TABLE missing_table ADD COLUMN y TEXT")));
        List<Schema.Migration> fixed = List.of(new Schema.Migration(Schema.VERSION - 1, List.of(
                "ALTER TABLE legacy_marker ADD COLUMN note TEXT NOT NULL DEFAULT ''",
                "UPDATE legacy_marker SET note='migrated'")));

        try (Connection connection = open(dbFile)) {
            assertThrows(IllegalStateException.class,
                    () -> Schema.apply(connection, true, dbFile, false, broken));
            /* 迁移失败后库回到原版本原结构，换正确语句可从同一版本重来 */
            Schema.apply(connection, true, dbFile, false, fixed);
            assertEquals(Schema.VERSION, Schema.readVersion(connection));
            assertEquals("migrated", textOf(connection, "SELECT note FROM legacy_marker"));
            assertFalse(tableExists(connection, "half_done"));
        }
    }

    @Test
    void currentVersionSkipsMigrationSteps() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION);

        List<Schema.Migration> migrations = List.of(new Schema.Migration(Schema.VERSION - 1, List.of(
                "CREATE TABLE half_done (x INTEGER NOT NULL)")));

        try (Connection connection = open(dbFile)) {
            Path backup = Schema.apply(connection, true, dbFile, false, migrations);
            assertEquals(null, backup);
            assertEquals(Schema.VERSION, Schema.readVersion(connection));
            assertFalse(tableExists(connection, "half_done"), "已是当前版本时不该再跑迁移");
        }
    }

    @Test
    void newerDatabaseIsNeverMigratedDown() throws Exception {
        Path dbFile = this.workDir.resolve("config.db").toAbsolutePath();
        seed(dbFile, Schema.VERSION + 1);

        try (Connection connection = open(dbFile)) {
            assertThrows(IllegalStateException.class,
                    () -> Schema.apply(connection, true, dbFile, false, List.of()));
            assertEquals(Schema.VERSION + 1, Schema.readVersion(connection));
            assertTrue(tableExists(connection, "legacy_marker"), "拒绝启动不能动库");
        }
        assertFalse(hasBackupFile());

        try (Connection connection = open(dbFile)) {
            Path backup = Schema.apply(connection, true, dbFile, true, List.of());
            assertNotNull(backup);
            assertEquals(Schema.VERSION, Schema.readVersion(connection));
            assertFalse(tableExists(connection, "legacy_marker"));
        }
    }

    /* ---------- 工具 ---------- */

    private Connection open(Path dbFile) throws Exception {
        DbBootstrap.ensureNativeLibrary(this.workDir);
        Class.forName("org.sqlite.JDBC");
        return DriverManager.getConnection("jdbc:sqlite:" + dbFile);
    }

    private boolean hasBackupFile() throws Exception {
        try (var files = Files.list(this.workDir)) {
            return files.anyMatch(p -> p.getFileName().toString().startsWith("config.db.bak."));
        }
    }

    private static boolean tableExists(Connection connection, String table) throws SQLException {
        try (var st = connection.prepareStatement(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")) {
            st.setString(1, table);
            try (ResultSet rs = st.executeQuery()) {
                return rs.next();
            }
        }
    }

    private static String textOf(Connection connection, String sql) throws SQLException {
        try (Statement st = connection.createStatement();
             ResultSet rs = st.executeQuery(sql)) {
            return rs.next() ? rs.getString(1) : null;
        }
    }
}
