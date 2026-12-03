package com.shimizukenta.secssim.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

/**
 * P1-60：读路径必须复用 SQLite 连接。
 *
 * <p>SQLite 的 {@code foreign_keys} / {@code busy_timeout} / {@code synchronous} 是
 * <b>连接级</b>属性：每次新建连接都要重跑一遍 PRAGMA。原来每读一次就新建一条连接
 * 并重跑 4 条 PRAGMA，界面轮询、事件流这类密集读会把这份开销摊到每一次读上。</p>
 */
class DbReaderConnectionReuseTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    /** 跑一条最简单的查询，确认连接真的能用。 */
    private static int one(Connection connection) throws Exception {
        try (Statement st = connection.createStatement();
             ResultSet rs = st.executeQuery("SELECT 1")) {
            assertTrue(rs.next());
            return rs.getInt(1);
        }
    }

    @Test
    @DisplayName("reader connections are reused instead of created per read")
    void readerConnectionsAreReused() throws Exception {
        try (Db db = Db.open(this.workDir)) {
            assertEquals(0, db.readerConnectionCount(), "刚打开时还没有读连接");

            try (Connection first = db.readConfig()) {
                assertEquals(1, one(first));
                assertEquals(1, db.readerConnectionCount());
            }

            try (Connection second = db.readConfig()) {
                assertEquals(1, one(second));
                assertEquals(1, db.readerConnectionCount(),
                        "第二次读必须复用同一条物理连接，不能每次新建 + 重跑 PRAGMA");
            }

            /* 两个库各一条 */
            try (Connection config = db.readConfig();
                 Connection runtime = db.readRuntime()) {
                assertEquals(1, one(config));
                assertEquals(1, one(runtime));
                assertEquals(2, db.readerConnectionCount());
            }
        }
    }

    /**
     * 归还后的连接必须还能继续用：代理的 close() 只是「归还」，不是真的关掉。
     */
    @Test
    @DisplayName("a returned reader connection stays usable")
    void returnedReaderConnectionStaysUsable() throws Exception {
        try (Db db = Db.open(this.workDir)) {
            for (int i = 0; i < 5; i++) {
                try (Connection connection = db.readConfig()) {
                    assertEquals(1, one(connection), "第 " + i + " 次读必须能正常执行");
                }
            }

            assertEquals(1, db.readerConnectionCount(),
                    "反复读同一条连接，不应该每次都新建物理连接");
        }
    }

    /**
     * 关闭门面时，池里的物理连接必须真的关掉：否则文件句柄会一直挂着。
     */
    @Test
    @DisplayName("closing the facade releases the pooled reader connections")
    void closeReleasesPooledReaderConnections() throws Exception {
        Db db = Db.open(this.workDir);
        try (Connection connection = db.readConfig()) {
            assertEquals(1, one(connection));
            assertEquals(1, db.readerConnectionCount());
        }
        db.close();

        /* 锁与连接都释放了：可以重新打开同一个工作目录 */
        try (Db reopened = Db.open(this.workDir)) {
            assertEquals(0, reopened.readerConnectionCount());
        }
    }
}
