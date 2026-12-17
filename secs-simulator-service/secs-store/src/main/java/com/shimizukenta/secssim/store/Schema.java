package com.shimizukenta.secssim.store;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;

/**
 * 双库表结构（3.0 设计 §2.2.1 / §2.2.2）。
 *
 * <p>两个文件物理隔离：<b>config.db</b> 是权威配置（可备份、有版本、软删除），
 * <b>runtime.db</b> 是可随时丢弃重建的运行态。</p>
 *
 * <p><b>版本策略：先读后判，能迁则迁。</b>启动时先读 meta.schema_version：
 * 与 {@link #VERSION} 一致就直接复用（建表语句全部 {@code IF NOT EXISTS}，
 * 顺带补齐被外部删掉的表与索引）；低于 {@link #VERSION} 时按 {@link Migration}
 * 逐级升级，整条迁移链在一个事务里——中途失败整体回滚、版本号不前进，下次启动
 * 从原版本重来；高于 {@link #VERSION}（旧程序打开新库）或没有完整迁移路径且
 * 未授权重建时拒绝启动。显式加 {@code --allow-schema-reset} 才降级为
 * 「先备份成 {@code <db>.bak.<时间戳>}、再按 {@link ResetStrategy} 重建」。
 * 绝不「写后覆盖版本号」——那会让旧结构看起来建表成功，下一版再也判断不出
 * 真实版本。</p>
 */
public final class Schema {

    /**
     * 当前实现对应的 schema 版本。
     *
     * <p>结构变更即递增，并且必须同时补一条 {@code from=VERSION-1} 的
     * {@link Migration}：只加版本号不加迁移，旧库启动时会因「缺少迁移路径」
     * 被拒绝（带 {@code --allow-schema-reset} 时会被重建，数据丢失）。</p>
     */
    public static final int VERSION = 5;

    /**
     * 版本不匹配时的重置策略。
     *
     * <p>当前只有 {@link DropAndRecreate}；将来要换成「导出 → 重建 → 导入」时
     * 只替换实现，{@link #apply} 不动。</p>
     */
    public interface ResetStrategy {
        /**
         * 清除旧结构（建表由 {@link #apply} 统一负责）。
         *
         * @param connection  目标库连接（未处于事务中）
         * @param dbPath      库文件路径
         * @param fromVersion 库里的版本
         * @param toVersion   程序要求的版本
         * @throws SQLException 清除失败
         */
        void reset(Connection connection, Path dbPath, int fromVersion, int toVersion) throws SQLException;
    }

    /** 当前唯一实现：DROP 全部用户表，随后由 {@link #apply} 按当前 DDL 重建。 */
    public static final class DropAndRecreate implements ResetStrategy {

        @Override
        public void reset(Connection connection, Path dbPath, int fromVersion, int toVersion)
                throws SQLException {
            dropAllTables(connection);
        }
    }

    private static final ResetStrategy RESET = new DropAndRecreate();

    /**
     * 一次结构升级：把库从 {@link #from()} 升到 {@code from + 1}。
     *
     * <p>只升一级：缺任何一级都能立刻发现「迁移链断了」，而不是靠一条大迁移
     * 跨多个版本蒙混过去。语句在 {@code BEGIN IMMEDIATE} 里按顺序执行，版本号
     * 与结构在同一个事务里提交——任一条语句失败就整体回滚，库仍是原版本、
     * 原有结构，修好语句后下次启动从同一版本重来（可重入）。</p>
     *
     * <p>语句只写「变化」，不必重复整份 DDL；同时要能重复执行而不报错
     * （{@code IF NOT EXISTS}、先查后加列）。事务已经保证了回滚，这条约束是
     * 给「将来某条语句被放到事务外执行」留的安全边界。</p>
     *
     * @param from       起点版本（1..{@code VERSION-1}）
     * @param statements 升级语句，按顺序执行
     */
    public record Migration(int from, List<String> statements) {

        public Migration {
            if (from < 1 || from >= VERSION) {
                throw new IllegalArgumentException(
                        "迁移起点必须在 1.." + (VERSION - 1) + " 之间: " + from);
            }
            statements = List.copyOf(statements);
            if (statements.isEmpty()) {
                throw new IllegalArgumentException("迁移 v" + from + " 没有任何语句");
            }
        }

        /** 目标版本：固定为起点 +1。 */
        public int to() {
            return this.from + 1;
        }

        private void applyTo(Connection connection) throws SQLException {
            for (String statement : this.statements) {
                exec(connection, statement);
            }
        }
    }

    /**
     * config.db 的增量迁移，按 {@code from} 严格递增。
     *
     * <p>v4：新增 {@code ui_preference}（区域分组等界面偏好），与设备/主机配置
     * 同库保存，换机器打开界面也能看到同一份分组。</p>
     *
     * <p>v5：{@code host} 新增 {@code protocol}（{@code hsms-ss} / {@code secs1-tcp}），
     * 主机实例可以按 SECS-I over TCP 连设备。SECS-I 的 T1/T2/T4、主从位与重试次数
     * 存在原本空置的 {@code timeouts_json} 里（HSMS 会话不用这一列）。</p>
     */
    private static final List<Migration> CONFIG_MIGRATIONS = List.of(
            new Migration(3, List.of(
                    """
                    CREATE TABLE IF NOT EXISTS ui_preference (
                      key        TEXT PRIMARY KEY,
                      value      TEXT NOT NULL,
                      updated_at INTEGER NOT NULL
                    )
                    """)),
            new Migration(4, List.of(
                    "ALTER TABLE host ADD COLUMN protocol TEXT NOT NULL DEFAULT 'hsms-ss'")));

    /** runtime.db 的增量迁移；规则同 {@link #CONFIG_MIGRATIONS}。 */
    private static final List<Migration> RUNTIME_MIGRATIONS = List.of();

    static {
        checkMigrations(CONFIG_MIGRATIONS, "config.db");
        checkMigrations(RUNTIME_MIGRATIONS, "runtime.db");
    }

    /** 迁移清单是内存常量，写错（重复版本、顺序颠倒）时启动即失败，别等到用户升级。 */
    private static void checkMigrations(List<Migration> migrations, String database) {
        int previous = 0;
        for (Migration migration : migrations) {
            if (migration.from() <= previous) {
                throw new IllegalStateException(database + " 的迁移定义必须按版本严格递增: v"
                        + migration.from());
            }
            previous = migration.from();
        }
    }

    private Schema() {
    }

    /** config.db 的建表语句（顺序即外键依赖顺序）。 */
    private static final String[] CONFIG_DDL = {
        """
        CREATE TABLE IF NOT EXISTS meta (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS device (
          id           TEXT PRIMARY KEY,
          name         TEXT NOT NULL,
          template_id  TEXT,
          auto_start   INTEGER NOT NULL DEFAULT 1,
          note         TEXT NOT NULL DEFAULT '',
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL,
          deleted_at   INTEGER
        )
        """,
        /* 软删后名字必须能重新使用，唯一性只约束未删除的行 */
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_device_name_live ON device(name) WHERE deleted_at IS NULL",
        """
        CREATE TABLE IF NOT EXISTS config_document (
          device_id       TEXT PRIMARY KEY REFERENCES device(id) ON DELETE CASCADE,
          body            TEXT NOT NULL,
          schema_version  INTEGER NOT NULL,
          revision        INTEGER NOT NULL,
          content_sha256  TEXT NOT NULL,
          updated_at      INTEGER NOT NULL,
          updated_by      TEXT NOT NULL DEFAULT 'local',
          change_note     TEXT NOT NULL DEFAULT ''
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS config_revision (
          device_id      TEXT NOT NULL,
          revision       INTEGER NOT NULL,
          body           TEXT NOT NULL,
          content_sha256 TEXT NOT NULL,
          created_at     INTEGER NOT NULL,
          created_by     TEXT NOT NULL,
          note           TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (device_id, revision)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS device_template (
          id TEXT PRIMARY KEY, label TEXT NOT NULL, description TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('builtin','custom')),
          readonly INTEGER NOT NULL, body TEXT NOT NULL,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS param_template (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
          body TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('builtin','custom')),
          readonly INTEGER NOT NULL,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS host_template (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          host TEXT NOT NULL,
          port INTEGER NOT NULL,
          device_id_num INTEGER NOT NULL DEFAULT 0,
          collector_json TEXT NOT NULL DEFAULT '{}',
          note TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
          CHECK (port BETWEEN 1 AND 65535)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS host (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          target_host TEXT NOT NULL,
          target_port INTEGER NOT NULL,
          target_device_id_num INTEGER NOT NULL DEFAULT 0,
          timeouts_json TEXT NOT NULL DEFAULT '{}',
          collector_json TEXT NOT NULL DEFAULT '{}',
          variable_catalog_json TEXT NOT NULL DEFAULT '{}',
          auto_reconnect INTEGER NOT NULL DEFAULT 0,
          protocol TEXT NOT NULL DEFAULT 'hsms-ss',
          note TEXT NOT NULL DEFAULT '',
          setting_revision INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
          CHECK (target_port BETWEEN 1 AND 65535)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS host_plan (
          host_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('trace','collect')),
          plan_id TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (host_id, kind, plan_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS ui_preference (
          key        TEXT PRIMARY KEY,
          value      TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
        """,
    };

    /** runtime.db 的建表语句。 */
    private static final String[] RUNTIME_DDL = {
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        """
        CREATE TABLE IF NOT EXISTS device_link (
          device_id TEXT PRIMARY KEY,
          phase TEXT NOT NULL,
          config_revision INTEGER NOT NULL,
          communicator_state TEXT NOT NULL DEFAULT 'NOT_SELECTED',
          control_state TEXT NOT NULL DEFAULT 'OFFLINE',
          bind_host TEXT, port INTEGER, device_id_num INTEGER,
          connected_at INTEGER, disconnected_at INTEGER,
          last_error TEXT NOT NULL DEFAULT ''
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS host_link (
          host_id TEXT PRIMARY KEY,
          phase TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT '', connected_at INTEGER, disconnected_at INTEGER,
          last_error TEXT NOT NULL DEFAULT '',
          applied_revision INTEGER NOT NULL DEFAULT 1,
          retry_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at INTEGER
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS runtime_plan_state (
          device_id TEXT NOT NULL, plan_id TEXT NOT NULL,
          enabled INTEGER NOT NULL,
          start_at INTEGER,
          next_fire_at INTEGER,
          last_fire_at INTEGER, fire_count INTEGER NOT NULL DEFAULT 0,
          skipped_count INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (device_id, plan_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS plan_execution (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id TEXT NOT NULL, plan_id TEXT NOT NULL, ceid INTEGER NOT NULL,
          idempotency_key TEXT NOT NULL UNIQUE,
          dry_run INTEGER NOT NULL DEFAULT 0,
          scheduled_at INTEGER NOT NULL, fired_at INTEGER NOT NULL,
          status TEXT NOT NULL,
          message_json TEXT NOT NULL DEFAULT '[]',
          effect_json  TEXT NOT NULL DEFAULT '[]',
          error TEXT NOT NULL DEFAULT ''
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_exec_time ON plan_execution(device_id, fired_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_exec_plan ON plan_execution(device_id, plan_id, fired_at DESC)",
        """
        CREATE TABLE IF NOT EXISTS runtime_svid_pin (
          device_id TEXT NOT NULL, svid INTEGER NOT NULL, value REAL NOT NULL,
          set_at INTEGER NOT NULL, PRIMARY KEY (device_id, svid)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS runtime_plan_override (
          device_id TEXT NOT NULL, plan_id TEXT NOT NULL,
          op TEXT NOT NULL CHECK (op IN ('add','update','delete')),
          body_json TEXT NOT NULL DEFAULT '{}',
          updated_at INTEGER NOT NULL, PRIMARY KEY (device_id, plan_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS runtime_catalog_edit (
          device_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('ceid','report','svid')),
          key INTEGER NOT NULL,
          op TEXT NOT NULL CHECK (op IN ('add','update','delete')),
          body_json TEXT NOT NULL DEFAULT '{}',
          updated_at INTEGER NOT NULL, PRIMARY KEY (device_id, kind, key)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS runtime_host_report (
          device_id TEXT NOT NULL, payload_json TEXT NOT NULL, updated_at INTEGER NOT NULL,
          PRIMARY KEY (device_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS link_event (
          id INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
          from_phase TEXT, to_phase TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT ''
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_link_event ON link_event(entity_id, at DESC)",
    };

    /**
     * 校验版本并按需升级或重建，然后建全部表并写入当前版本。
     *
     * <p>决策顺序：新库（0）或同版本 → 建表并写版本；旧库（低于当前版本）→
     * 逐级迁移，迁移链缺失或执行失败时按 {@code allowReset} 决定「备份后重建」
     * 还是报错；库比程序新 → 无法降级，只能备份后重建或拒绝启动。</p>
     *
     * @param connection     目标库连接
     * @param configDatabase true = config.db 的 DDL 与迁移；false = runtime.db
     * @param dbPath         库文件路径（报错提示与备份文件名都用它）
     * @param allowReset     true = 迁移不可行/失败时备份后重建；false = 直接拒绝
     * @return 本次重建产生的备份文件路径；未发生重建时返回 {@code null}
     * @throws SQLException          建表 / 迁移 / 读写版本失败
     * @throws IllegalStateException 迁移不可行且未授权重建，或库比程序新
     */
    public static Path apply(Connection connection, boolean configDatabase, Path dbPath,
                             boolean allowReset) throws SQLException {
        return apply(connection, configDatabase, dbPath, allowReset,
                configDatabase ? CONFIG_MIGRATIONS : RUNTIME_MIGRATIONS);
    }

    /**
     * 带迁移清单的版本（包内可见）：测试用它构造「旧库 + 指定迁移」的场景，
     * 生产路径走 {@link #apply(Connection, boolean, Path, boolean)} 的固定清单。
     *
     * @param connection     目标库连接
     * @param configDatabase true = config.db 的建表语句；false = runtime.db
     * @param dbPath         库文件路径
     * @param allowReset     迁移不可行/失败时是否备份后重建
     * @param migrations     迁移清单（按 {@code from} 查找，不要求有序）
     * @return 本次重建产生的备份文件路径；未发生重建时返回 {@code null}
     * @throws SQLException          建表 / 迁移 / 读写版本失败
     * @throws IllegalStateException 迁移不可行且未授权重建，或库比程序新
     */
    static Path apply(Connection connection, boolean configDatabase, Path dbPath,
                      boolean allowReset, List<Migration> migrations) throws SQLException {
        int found = readVersion(connection);
        if (found == 0 || found == VERSION) {
            init(connection, configDatabase);
            return null;
        }
        if (found < VERSION) {
            SQLException failure = migrate(connection, configDatabase, found, migrations);
            if (failure == null) {
                return null;
            }
            if (!allowReset) {
                throw new IllegalStateException(
                        "数据库版本偏低：库为 v" + found + "，程序要求 v" + VERSION
                        + "，但没有可用的迁移路径或迁移失败（" + failure.getMessage() + "）。"
                        + "请先备份 " + dbPath + "，确认要自动重建再加 --allow-schema-reset"
                        + "（运行态库可直接删；配置库删除后需重新导入设备配置）。",
                        failure);
            }
        } else if (!allowReset) {
            throw new IllegalStateException(
                    "数据库版本不匹配：库为 v" + found + "，程序要求 v" + VERSION
                    + "。库比程序新，无法降级。请备份后删除 " + dbPath
                    + " 再重启（运行态库可直接删；配置库删除后需重新导入设备配置）。"
                    + " 确认要自动重建请加 --allow-schema-reset。");
        }
        return resetToCurrent(connection, configDatabase, dbPath, found);
    }

    /**
     * 新库或同版本库：建全部表并写版本，一个事务完成。
     *
     * <p>同版本也跑建表语句是刻意的：全部 {@code IF NOT EXISTS}，能补齐被外部
     * 删掉的表与索引；不会改动任何已有列，也就不会把结构改坏。</p>
     */
    private static void init(Connection connection, boolean configDatabase) throws SQLException {
        boolean begun = false;
        try {
            exec(connection, "BEGIN IMMEDIATE");
            begun = true;
            createAll(connection, configDatabase);
            writeVersion(connection, VERSION);
            exec(connection, "COMMIT");
            begun = false;
        } finally {
            if (begun) {
                rollbackQuietly(connection);
            }
        }
    }

    /**
     * 从 {@code from} 逐级升到 {@link #VERSION}；成功返回 {@code null}，失败返回原始异常。
     *
     * <p>整条链在一个事务里：任一级缺失或语句报错都整体回滚，版本号不前进，
     * 库保持原结构，修好后下次启动从同一版本重来（可重入）。</p>
     */
    private static SQLException migrate(Connection connection, boolean configDatabase, int from,
                                        List<Migration> migrations) {
        boolean begun = false;
        try {
            exec(connection, "BEGIN IMMEDIATE");
            begun = true;
            int version = from;
            while (version < VERSION) {
                Migration step = stepOf(migrations, version);
                if (step == null) {
                    throw new SQLException("缺少 v" + version + " → v" + (version + 1) + " 的迁移步骤");
                }
                step.applyTo(connection);
                writeVersion(connection, step.to());
                version = step.to();
            }
            /* 迁移只写「变化」；建表语句兜底补齐漏写的 IF NOT EXISTS 项 */
            createAll(connection, configDatabase);
            exec(connection, "COMMIT");
            begun = false;
            return null;
        } catch (SQLException e) {
            if (begun) {
                try {
                    exec(connection, "ROLLBACK");
                } catch (SQLException suppressed) {
                    e.addSuppressed(suppressed);
                }
            }
            return e;
        }
    }

    private static Migration stepOf(List<Migration> migrations, int from) {
        for (Migration migration : migrations) {
            if (migration.from() == from) {
                return migration;
            }
        }
        return null;
    }

    /**
     * 兜底重建：先备份，再 DROP + CREATE + 写版本。
     *
     * <p>备份是文件级操作，必须在事务之外完成（VACUUM INTO 自己会开读事务）；
     * DROP + CREATE + 写版本必须是一个事务，否则升级途中断电会留下空库，
     * 下次启动被当成全新库，设备配置静默消失。</p>
     */
    private static Path resetToCurrent(Connection connection, boolean configDatabase, Path dbPath,
                                       int fromVersion) throws SQLException {
        Path backupPath = backup(connection, dbPath);
        boolean begun = false;
        try {
            exec(connection, "BEGIN IMMEDIATE");
            begun = true;
            RESET.reset(connection, dbPath, fromVersion, VERSION);
            createAll(connection, configDatabase);
            writeVersion(connection, VERSION);
            exec(connection, "COMMIT");
            begun = false;
        } finally {
            if (begun) {
                rollbackQuietly(connection);
            }
        }
        return backupPath;
    }

    /** 回滚失败不掩盖原始异常：这里只吞掉 ROLLBACK 自身的问题。 */
    private static void rollbackQuietly(Connection connection) {
        try {
            exec(connection, "ROLLBACK");
        } catch (SQLException ignored) {
            /* 原始异常更重要 */
        }
    }

    private static void exec(Connection connection, String sql) throws SQLException {
        try (Statement st = connection.createStatement()) {
            st.executeUpdate(sql);
        }
    }

    /**
     * 读 schema 版本；meta 表不存在（首次启动）返回 0。
     *
     * <p>「meta 表存在但没有 schema_version」不再当成 0：那说明库是坏的
     * （建表建到一半、或被外部改过），当成全新库会直接建空表并写版本，
     * 把用户的设备配置静默清掉。宁可启动失败并给出删库提示。</p>
     *
     * @param connection 目标库连接
     * @return 库里的版本号，未初始化返回 0
     * @throws SQLException 查询失败、版本值不是整数，或库结构不完整
     */
    static int readVersion(Connection connection) throws SQLException {
        if (!tableExists(connection, "meta")) {
            return 0;
        }
        try (PreparedStatement st = connection.prepareStatement(
                "SELECT value FROM meta WHERE key='schema_version'");
             ResultSet rs = st.executeQuery()) {
            if (!rs.next()) {
                throw new SQLException(
                        "meta 表存在但缺少 schema_version：库结构不完整（可能是上一次建表中途失败）。"
                        + "请备份后删除该库文件再启动。");
            }
            String raw = rs.getString(1);
            try {
                return Integer.parseInt(raw.trim());
            } catch (NumberFormatException e) {
                throw new SQLException("meta.schema_version 不是整数: " + raw, e);
            }
        }
    }

    private static boolean tableExists(Connection connection, String table) throws SQLException {
        try (PreparedStatement st = connection.prepareStatement(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")) {
            st.setString(1, table);
            try (ResultSet rs = st.executeQuery()) {
                return rs.next();
            }
        }
    }

    private static void createAll(Connection connection, boolean configDatabase) throws SQLException {
        for (String ddl : (configDatabase ? CONFIG_DDL : RUNTIME_DDL)) {
            try (Statement st = connection.createStatement()) {
                st.executeUpdate(ddl);
            }
        }
    }

    private static void writeVersion(Connection connection, int version) throws SQLException {
        try (PreparedStatement st = connection.prepareStatement(
                "INSERT INTO meta(key, value) VALUES('schema_version', ?) "
                        + "ON CONFLICT(key) DO UPDATE SET value=excluded.value")) {
            st.setString(1, String.valueOf(version));
            st.executeUpdate();
        }
    }

    /**
     * 备份库文件；失败直接抛异常，不允许在没备份的情况下继续重建。
     *
     * <p>优先 {@code VACUUM INTO}（WAL 下直接复制主文件会丢未 checkpoint 的写入）；
     * 旧 SQLite 不支持时退化为复制 db + -wal + -shm 三个文件。</p>
     *
     * @return 备份文件路径
     */
    private static Path backup(Connection connection, Path dbPath) {
        Path target = dbPath.resolveSibling(dbPath.getFileName()
                + ".bak." + LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss-SSS")));
        SQLException vacuumFailure;
        try (Statement st = connection.createStatement()) {
            st.execute("VACUUM INTO '" + target.toString().replace("'", "''") + "'");
            return target;
        } catch (SQLException e) {
            /* VACUUM INTO 失败（版本过旧不支持 / 目标已存在 / 磁盘或权限错误）→
               退化为文件复制兜底，但真实原因不能吞：挂在后续失败异常的 cause 上。 */
            vacuumFailure = e;
        }
        try {
            /* 复制前必须把 WAL 收进主文件：WAL 活跃时裸复制 db+wal+shm 可能不一致。
               这里失败就中止——拿着一个缺最近提交的备份去 DROP 全库，
               等于用坏备份换掉真数据，比直接报错更糟。 */
            try (Statement st = connection.createStatement()) {
                st.execute("PRAGMA wal_checkpoint(TRUNCATE)");
            }
        } catch (SQLException e) {
            e.addSuppressed(vacuumFailure);
            throw new StoreException("schema 版本不匹配，备份前 WAL checkpoint 失败"
                    + "（拒绝在数据可能丢失的情况下重建）: " + dbPath + ": " + e.getMessage(), e);
        }
        try {
            Files.copy(dbPath, target, StandardCopyOption.REPLACE_EXISTING);
            for (String suffix : new String[] {"-wal", "-shm"}) {
                Path side = Path.of(dbPath + suffix);
                if (Files.exists(side)) {
                    Files.copy(side, Path.of(target + suffix), StandardCopyOption.REPLACE_EXISTING);
                }
            }
        } catch (IOException e) {
            e.initCause(vacuumFailure);
            throw new StoreException("schema 版本不匹配，备份数据库失败（拒绝继续重建）: "
                    + target + ": " + e.getMessage(), e);
        }
        return target;
    }

    /** 删掉全部用户表（索引随表一起消失；保留 sqlite_ 内部表）。 */
    private static void dropAllTables(Connection connection) throws SQLException {
        List<String> tables = new ArrayList<>();
        try (Statement st = connection.createStatement();
             ResultSet rs = st.executeQuery(
                     "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")) {
            while (rs.next()) {
                tables.add(rs.getString(1));
            }
        }
        /* 关外键再 DROP：开着外键 DROP 父表会触发隐式 DELETE 而撞约束 */
        try (Statement st = connection.createStatement()) {
            st.execute("PRAGMA foreign_keys=OFF");
        }
        try (Statement st = connection.createStatement()) {
            for (String table : tables) {
                st.executeUpdate("DROP TABLE IF EXISTS \"" + table.replace("\"", "\"\"") + "\"");
            }
        } finally {
            try (Statement st = connection.createStatement()) {
                st.execute("PRAGMA foreign_keys=ON");
            } catch (SQLException ignored) {
                /* 恢复失败不掩盖 DROP 的结果；Db 打开连接时会重新设置 */
            }
        }
    }
}
