package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

import com.shimizukenta.secssim.app.event.EventBus;
import com.shimizukenta.secssim.app.session.SessionManager;
import com.shimizukenta.secssim.app.session.SessionState;
import com.shimizukenta.secssim.store.ConfigRepository;
import com.shimizukenta.secssim.store.Db;
import com.shimizukenta.secssim.store.TemplateRepository;

/**
 * 会话生命周期的并发守卫：同端口并发创建只能活一个；不同会话可并行；
 * 同会话的启动/重载/关闭互斥；失败与关闭都必须把端口占位还回去。
 *
 * <p>这些用例盯的是"判空与 open 之间没有原子性"这类只在并发下出现的
 * 端口泄漏与重复监听——单线程用例跑一万遍也发现不了。</p>
 */
class SessionLauncherConcurrencyTest {

    /* 不自动清理：SQLite 原生库释放到 native/ 后被 JVM 持有，Windows 上删不掉 */
    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    private SessionManager sessions;
    private SessionLauncher launcher;
    private ConfigRepository repo;
    private Db db;

    @BeforeEach
    void setUp() {
        this.sessions = new SessionManager();
        this.launcher = new SessionLauncher(this.sessions, new EventBus(), this.workDir);
        this.db = Db.open(this.workDir.resolve("db").normalize());
        this.repo = new ConfigRepository(this.db);
        this.launcher.configStore(new ConfigStore(this.repo,
                new TemplateRepository(this.db), this.workDir));
    }

    @AfterEach
    void tearDown() {
        this.sessions.closeAll();
        this.db.close();
    }

    @Test
    void concurrentCreatesOnSamePortKeepExactlyOneSession() throws Exception {
        int port = freePort();
        write("a.json", configWithPort("a", "A", port));
        write("b.json", configWithPort("b", "B", port));

        List<Object> outcomes = runConcurrently(
                () -> this.launcher.create("a.json"),
                () -> this.launcher.create("b.json"));

        List<String> created = new ArrayList<>();
        List<Throwable> failed = new ArrayList<>();
        for (Object outcome : outcomes) {
            if (outcome instanceof Throwable error) {
                failed.add(error);
            } else {
                created.add((String) outcome);
            }
        }
        assertEquals(1, created.size(), "同端口并发创建只能成功一个: " + outcomes);
        assertEquals(1, failed.size(), "另一个必须以端口冲突失败: " + outcomes);
        assertInstanceOf(IOException.class, failed.get(0), String.valueOf(failed.get(0)));
        assertTrue(failed.get(0).getMessage().contains("占用"), failed.get(0).getMessage());
        assertEquals(1, this.sessions.list().size(), "失败方不能留下半个会话");
    }

    @Test
    void concurrentCreatesOnDifferentPortsBothSucceed() throws Exception {
        int firstPort = freePort();
        int secondPort = freePort();
        while (secondPort == firstPort) {
            secondPort = freePort();
        }
        write("x.json", configWithPort("x", "X", firstPort));
        write("y.json", configWithPort("y", "Y", secondPort));

        List<Object> outcomes = runConcurrently(
                () -> this.launcher.create("x.json"),
                () -> this.launcher.create("y.json"));

        for (Object outcome : outcomes) {
            assertInstanceOf(String.class, outcome, "不同端口的创建不该互相失败: " + outcomes);
        }
        assertEquals(2, this.sessions.list().size());
    }

    @Test
    void concurrentReloadsOfOneSessionLeaveItRunningOnce() throws Exception {
        int port = freePort();
        write("d.json", configWithPort("d", "V1", port));
        String id = this.launcher.create("d.json");

        /* 改 deviceId（连接标识变化）但端口不变：两次重载都要走「先关旧再开新」 */
        write("d.json", configWithPort("d", "V2", port)
                .replace("\"deviceId\": 61", "\"deviceId\": 62"));

        List<Object> outcomes = runConcurrently(
                () -> this.launcher.reload(id),
                () -> this.launcher.reload(id));

        for (Object outcome : outcomes) {
            assertFalse(outcome instanceof Throwable, "同会话并发重载不该失败: " + outcomes);
        }
        assertEquals(1, this.sessions.list().size(), "重载不能留下第二个会话实例");
        var running = this.sessions.find(id).orElseThrow(() -> new AssertionError("会话不该消失"));
        assertEquals(SessionState.OPEN, running.state());
        assertEquals(port, running.hostTarget().port());
    }

    @Test
    void concurrentCloseAndReloadLeaveNoSessionOrPortLeak() throws Exception {
        int port = freePort();
        write("e.json", configWithPort("e", "V1", port));
        String id = this.launcher.create("e.json");
        write("e.json", configWithPort("e", "V2", port)
                .replace("\"deviceId\": 61", "\"deviceId\": 62"));

        List<Object> outcomes = runConcurrently(
                () -> this.launcher.reload(id),
                () -> this.launcher.close(id));

        for (Object outcome : outcomes) {
            assertFalse(outcome instanceof Throwable, "关闭与重载必须串行化而不是互相打脸: " + outcomes);
        }
        assertTrue(this.sessions.find(id).isEmpty(), "最终不能残留会话");
        assertTrue(this.launcher.sourceOf(id).isEmpty(), "来源也要一起清掉");

        /* 端口占位必须释放：同一个端口还能再建会话 */
        write("f.json", configWithPort("f", "F", port));
        String again = this.launcher.create("f.json");
        assertTrue(this.sessions.find(again).isPresent());
    }

    @Test
    void closeReleasesPortForReuse() throws Exception {
        int port = freePort();
        write("h.json", configWithPort("h", "H", port));
        String id = this.launcher.create("h.json");

        assertTrue(this.launcher.close(id));
        String again = this.launcher.create("h.json");
        assertTrue(this.sessions.find(again).isPresent(), "关闭后同端口必须能重新建会话");
    }

    @Test
    void failedCreateReleasesPortReservation() throws Exception {
        int port = freePort();
        write("g.json", configWithPort("g", "G", port));

        try (ServerSocket occupied = new ServerSocket()) {
            occupied.setReuseAddress(false);
            occupied.bind(new InetSocketAddress("127.0.0.1", port));
            assertThrows(IOException.class, () -> this.launcher.create("g.json"));
        }
        assertTrue(this.sessions.list().isEmpty(), "创建失败不能留下半个会话");

        /* 外部占用解除后必须还能建：占位没有泄漏 */
        String id = this.launcher.create("g.json");
        assertTrue(this.sessions.find(id).isPresent());
    }

    /* ---------- 工具 ---------- */

    @FunctionalInterface
    private interface Task {
        Object run() throws Exception;
    }

    /**
     * 让所有任务在同一起跑线上并发执行；异常作为结果返回，便于断言"谁失败了"。
     */
    private static List<Object> runConcurrently(Task... tasks) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(tasks.length);
        CountDownLatch ready = new CountDownLatch(tasks.length);
        CountDownLatch go = new CountDownLatch(1);
        List<Future<Object>> futures = new ArrayList<>();
        try {
            for (Task task : tasks) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    go.await();
                    return task.run();
                }));
            }
            ready.await(5, TimeUnit.SECONDS);
            go.countDown();
            List<Object> outcomes = new ArrayList<>();
            for (Future<Object> future : futures) {
                try {
                    outcomes.add(future.get(15, TimeUnit.SECONDS));
                } catch (ExecutionException e) {
                    outcomes.add(e.getCause());
                }
            }
            return outcomes;
        } finally {
            pool.shutdownNow();
        }
    }

    private void write(String name, String content) throws IOException {
        String stem = name.substring(0, name.length() - 5);
        try {
            if (this.repo.findDevice(stem).isPresent()) {
                this.repo.saveDocument(stem, content, null, "test", "");
            } else {
                this.repo.createDevice(stem, null, content, true, "test");
            }
        } catch (RuntimeException e) {
            throw new IOException(e.getMessage(), e);
        }
    }

    private static String configWithPort(String id, String marker, int port) {
        return """
                {"schemaVersion": 7,
                 "session": {"id": "%s", "passive": true, "bindHost": "127.0.0.1",
                             "port": %d, "deviceId": 61, "seed": 3},
                 "equipment": {"name": "LINE-%s", "idSpace": {},
                   "units": [{ "unitId": 1, "name": "CH1", "injectUnitId": false,
                     "svids": [{ "offset": 1, "slot": "TEMP", "type": "F4", "unit": "C" }],
                     "reports": [],
                     "ceids": [{ "offset": 1, "slot": "BEAT", "reports": [] }] }]},
                 "events": {"maxPerSec": 5, "plans": []}}
                """.formatted(id, port, marker);
    }

    private static int freePort() {
        try (ServerSocket socket = new ServerSocket(0)) {
            socket.setReuseAddress(true);
            return socket.getLocalPort();
        } catch (IOException e) {
            throw new IllegalStateException("找不到可用端口", e);
        }
    }
}
