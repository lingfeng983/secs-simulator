package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

import com.shimizukenta.secssim.api.http.ConfigOutcome;
import com.shimizukenta.secssim.api.http.DemoDevice;
import com.shimizukenta.secssim.app.config.SessionConfig;
import com.shimizukenta.secssim.app.config.SessionConfigJson;
import com.shimizukenta.secssim.app.session.SessionManager;
import com.shimizukenta.secssim.store.ConfigRepository;
import com.shimizukenta.secssim.store.Db;
import com.shimizukenta.secssim.store.TemplateRepository;

/**
 * 创建演示设备：内置演示配置能编译、名字与端口避开已占用的、未知类型不动库。
 *
 * <p>这三条是「点一下就能看懂这台工具」的全部前提：演示配置编译不过，
 * 用户看到的是一台启动就报错的设备；名字或端口撞上已有设备，
 * 用户看到的是「端口被占用」而不知道为什么。</p>
 */
class DemoDeviceCreateTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    private ConfigStore store;
    private SessionManager sessions;

    @BeforeEach
    void setUp() {
        Db db = Db.open(this.workDir);
        this.store = new ConfigStore(new ConfigRepository(db), new TemplateRepository(db), this.workDir);
        this.sessions = new SessionManager();
    }

    @Test
    void everyCatalogEntryLoadsAndCompiles() {
        assertEquals(2, DemoDevices.catalog().size(), "演示目录应有刻蚀与 CVD 两项");
        for (DemoDevices.Entry entry : DemoDevices.catalog()) {
            String text = DemoDevices.json(entry.id()).orElseThrow(
                    () -> new AssertionError("缺少演示配置: " + entry.id()));
            assertEquals(List.of(), ConfigStore.validate(text),
                    entry.id() + " 的演示配置必须能直接编译");
        }
        assertTrue(DemoDevices.json("nope").isEmpty(), "未知类型不该拼出资源路径");
    }

    @Test
    void unknownKindIsReportedAndNothingIsWritten() {
        DemoDevice.Result result = DemoDeviceCreate.create("nope", this.store, this.sessions);

        assertEquals(1, result.failed().size());
        assertEquals("unknown-kind", result.failed().get(0).error());
        assertTrue(result.created().isEmpty());
        assertEquals(0, this.store.list().size(), "未知类型不该顺手建出设备");
    }

    @Test
    void emptyKindCreatesOneDevicePerKind() throws Exception {
        DemoDevice.Result result = DemoDeviceCreate.create("", this.store, this.sessions);

        assertEquals(List.of(), result.failed().stream().map(DemoDevice.Failed::message).toList());
        assertEquals(2, result.created().size());
        for (DemoDevice.Created created : result.created()) {
            String text = this.store.read(created.name());
            SessionConfig config = SessionConfigJson.parse(text);
            assertEquals(created.deviceName(), config.spec().id(), "会话 id 跟设备名走");
            assertEquals(created.deviceName(), config.spec().name(), "设备名与文件名同源");
            assertEquals(created.port(), config.spec().port(), "端口按这台自己的值写进正文");
            assertEquals(created.deviceId(), config.spec().deviceId());
            assertEquals(List.of(), ConfigStore.validate(text), "建出来的演示设备必须能编译");
        }
    }

    @Test
    void secondRunPicksTheNextFreeNameAndPort() {
        DemoDevice.Result first = DemoDeviceCreate.create("etch", this.store, this.sessions);
        DemoDevice.Result second = DemoDeviceCreate.create("etch", this.store, this.sessions);

        assertEquals("demo-etch.json", first.created().get(0).name());
        assertEquals("demo-etch-2.json", second.created().get(0).name(), "重名要顺延序号");
        assertNotEquals(first.created().get(0).port(), second.created().get(0).port(),
                "两台演示设备不能写同一个端口");
        assertEquals(2, this.store.list().size());
    }

    @Test
    void portsOfExistingDevicesAreAvoided() {
        assertEquals(ConfigOutcome.OK, this.store
                .createNamed("dev-1.json", "etch", "dev-1", 15730, "0.0.0.0", true, 0).outcome());

        DemoDevice.Result result = DemoDeviceCreate.create("etch", this.store, this.sessions);

        assertEquals(1, result.created().size());
        assertNotEquals(15730, result.created().get(0).port(),
                "配置里已占用的端口要避开，否则启动第二台时才撞");
    }
}
