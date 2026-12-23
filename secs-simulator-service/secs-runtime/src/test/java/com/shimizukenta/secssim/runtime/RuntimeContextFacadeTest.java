package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

import com.shimizukenta.secssim.api.http.ApiContext;
import com.shimizukenta.secssim.api.http.ConfigOutcome;
import com.shimizukenta.secssim.api.http.ConfigResult;
import com.shimizukenta.secssim.api.http.DeviceBatch;
import com.shimizukenta.secssim.api.http.SessionOutcome;
import com.shimizukenta.secssim.app.audit.AuditLog;
import com.shimizukenta.secssim.app.event.EventBus;
import com.shimizukenta.secssim.app.event.MessageLog;
import com.shimizukenta.secssim.app.event.NoticeBus;
import com.shimizukenta.secssim.app.session.SessionManager;
import com.shimizukenta.secssim.store.ConfigRepository;
import com.shimizukenta.secssim.store.Db;
import com.shimizukenta.secssim.store.HostRepository;
import com.shimizukenta.secssim.store.ParamTemplateRepository;
import com.shimizukenta.secssim.store.PlanExecutionRepository;
import com.shimizukenta.secssim.store.RuntimeStateRepository;
import com.shimizukenta.secssim.store.TemplateRepository;
import com.shimizukenta.secssim.store.UiPreferencesRepository;

/**
 * 运行时门面（RuntimeContext / RuntimeApi / 各委托）的落地测试。
 *
 * <p>不启 HTTP、不建 HSMS 监听：用真实的双库与存储对象装配 RuntimeContext，
 * 覆盖配置读写与版本回滚、模板与区域偏好、批量新建设备/批量动作、主机实例与
 * 方案库、报文/审计/指标等接口落地的返回形状。</p>
 */
class RuntimeContextFacadeTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    private Db db;
    private MessageLog messageLog;
    private AuditLog auditLog;
    private RuntimeContext context;

    @BeforeEach
    void open() throws Exception {
        this.db = Db.open(this.workDir);
        ConfigRepository configRepo = new ConfigRepository(this.db);
        TemplateRepository templateRepo = new TemplateRepository(this.db);
        ParamTemplateRepository paramRepo = new ParamTemplateRepository(this.db);
        HostRepository hostRepo = new HostRepository(this.db);
        RuntimeStateRepository linkState = new RuntimeStateRepository(this.db);
        PlanExecutionRepository planExecutions = new PlanExecutionRepository(this.db);
        UiPreferencesRepository uiPreferences = new UiPreferencesRepository(this.db);
        ConfigStore configStore = new ConfigStore(configRepo, templateRepo, this.workDir);
        TemplateStore templates = new TemplateStore(this.workDir, templateRepo);
        ParamTemplateStore paramTemplates = new ParamTemplateStore(paramRepo);
        SessionManager sessions = new SessionManager();
        EventBus bus = new EventBus();
        NoticeBus notices = new NoticeBus();
        SessionLauncher launcher = new SessionLauncher(sessions, bus, this.workDir);
        launcher.noticeBus(notices);
        launcher.configStore(configStore);
        this.messageLog = MessageLog.open(this.workDir, 100);
        this.auditLog = AuditLog.open(this.workDir, 100);
        this.context = new RuntimeContext("integrated", "test-version", () -> ",\"extra\":true", () -> { },
                sessions, launcher, configStore, templates, paramTemplates, this.messageLog,
                this.auditLog, bus, notices, hostRepo, linkState, planExecutions, configRepo,
                uiPreferences);
    }

    @AfterEach
    void close() {
        if (this.context != null) {
            this.context.close();
        }
        if (this.messageLog != null) {
            this.messageLog.close();
        }
        if (this.auditLog != null) {
            this.auditLog.close();
        }
        if (this.db != null) {
            this.db.close();
        }
    }

    @Test
    void identityRegionsAndConfigLifecycle() {
        assertEquals("integrated", this.context.mode());
        assertEquals("test-version", this.context.version());
        assertEquals(",\"extra\":true", this.context.extraHealthJson());

        assertTrue(this.context.saveRegions("{\"groups\":[{\"name\":\"A\",\"devices\":[\"line1.json\"]}]}"));
        assertTrue(this.context.regionsJson().contains("line1.json"));

        assertEquals("[]", this.context.configsJson());
        assertEquals(ConfigOutcome.OK, this.context.createConfig("line1.json").outcome());
        assertTrue(this.context.configsJson().contains("line1.json"));

        String body = this.context.configText("line1.json");
        assertNotNull(body);
        assertEquals(List.of(), this.context.validateConfig(body));
        assertFalse(this.context.validateConfig("{}").isEmpty(), "非法配置必须给出问题清单");

        ApiContext.ConfigSnapshot snapshot = this.context.configSnapshot("line1.json");
        assertNotNull(snapshot);
        assertEquals(body, snapshot.text());
        assertNotNull(this.context.configModifiedMs("line1.json"));

        assertEquals(ConfigOutcome.OK,
                this.context.saveConfig("line1.json", body, snapshot.modifiedMs()).outcome());
        assertEquals(ConfigOutcome.CONFLICT,
                this.context.saveConfig("line1.json", body, 1L).outcome(),
                "If-Match 过旧必须拒绝覆盖");

        assertTrue(this.context.configRevisionsV2("line1.json", 10).contains("revisions"));
        assertTrue(this.context.configRevisionV2("line1.json", 1L).contains("body"));
        assertEquals(ConfigOutcome.OK,
                this.context.revertConfigV2("line1.json", 1L, this.context.configModifiedMs("line1.json")).outcome());

        assertTrue(this.context.configTemplatesJson().contains("\"id\":\"bare\""));
        assertTrue(this.context.templatesJson().startsWith("["));
        assertTrue(this.context.paramTemplatesJson().startsWith("["));

        String preview = this.context.configPreviewJson(body, 0L, 10_000L, 10, Set.of(), true);
        assertNotNull(preview);
        assertTrue(preview.contains("\"series\""), preview);
        assertNull(this.context.configPreviewJson("{}", 0L, 1_000L, 10), "非法草稿预览返回 null");

        assertEquals(ConfigOutcome.OK, this.context.deleteConfig("line1.json").outcome());
        assertNull(this.context.configText("line1.json"));
        assertEquals(ConfigOutcome.NOT_FOUND, this.context.deleteConfig("missing.json").outcome());
    }

    @Test
    void batchCreateThenBatchDeleteCoversActions() {
        DeviceBatch.Result created = this.context.createDevicesBatch(
                new DeviceBatch.Request("bare", "dev", 1, 2, 5300, "127.0.0.1", true, false));

        assertTrue(created.problems().isEmpty(), "合法请求不应有问题: " + created.problems());
        assertTrue(created.conflicts().isEmpty());
        assertEquals(2, created.created().size());
        assertEquals(5300, created.created().get(0).port());
        assertEquals(5301, created.created().get(1).port());
        assertTrue(this.context.configsJson().contains("dev1.json"));
        assertTrue(this.context.configsJson().contains("dev2.json"));

        assertEquals(ConfigOutcome.CONFLICT,
                this.context.createConfig("dev1.json").outcome(),
                "同名配置应冲突");

        var deleted = this.context.batchDevicesV2("delete", List.of("dev1.json", "dev2.json"), "", 0, 0);
        assertNotNull(deleted);
        assertEquals("delete", deleted.action());
        assertEquals(2, deleted.succeeded());
        assertEquals(0, deleted.failed());
        assertFalse(this.context.configsJson().contains("dev1.json"));
        assertNull(this.context.batchDevicesV2("unknown-action", List.of(), "", 0, 0));
    }

    @Test
    void hostInstanceSettingsPlansVariablesAndTemplates() {
        ApiContext.HostOpenResult opened = this.context.openHostV2(
                "h1", "127.0.0.1", 50_000, 10, false, false, "hsms-ss");
        assertEquals(SessionOutcome.OK, opened.outcome());
        assertFalse(opened.hostId().isBlank());
        String hostId = opened.hostId();

        assertTrue(this.context.hostsV2Json().contains(hostId));
        assertNotNull(this.context.hostV2Json(hostId));

        ApiContext.HostSaveResult saved = this.context.saveHostSettingsV2(
                hostId, "renamed", "127.0.0.1", 50_001, 11, "hsms-ss");
        assertEquals(200, saved.status());
        assertTrue(saved.json().contains("\"ok\":true"), saved.json());
        assertTrue(saved.json().contains("\"changed\":[\"name\",\"target\"]"), "目标变化必须在 changed 里: " + saved.json());

        assertEquals(404, this.context.saveHostSettingsV2("missing", "x", "127.0.0.1", 1, 1, "").status());

        assertEquals("[]", this.context.hostPlansV2Json(hostId, "trace"));
        assertEquals(SessionOutcome.OK,
                this.context.saveHostPlanV2(hostId, "trace", "p1", "{\"id\":\"p1\"}"));
        assertTrue(this.context.hostPlansV2Json(hostId, "trace").contains("p1"));
        assertEquals(SessionOutcome.OK,
                this.context.deleteHostPlanV2(hostId, "trace", "p1"));
        assertEquals(SessionOutcome.UNKNOWN_SESSION,
                this.context.deleteHostPlanV2(hostId, "trace", "missing"));

        assertTrue(this.context.hostVariableDeclareV2(hostId, 1001, "F4"));
        assertTrue(this.context.hostVariablesV2(hostId).contains("1001"));

        assertEquals(SessionOutcome.OK,
                this.context.createHostTemplateV2("", "模板", "127.0.0.1", 50_002, 12, "note"));
        String templates = this.context.hostTemplatesJson();
        assertTrue(templates.contains("模板"), templates);
        String templateId = java.util.regex.Pattern.compile("\"id\":\"([^\"]+)\"").matcher(templates).results()
                .map(m -> m.group(1)).findFirst().orElseThrow();
        assertEquals(SessionOutcome.OK,
                this.context.createHostTemplateV2(templateId, "改名", "127.0.0.1", 50_003, 12, "note2"));
        assertTrue(this.context.hostTemplatesJson().contains("改名"));
        assertEquals(SessionOutcome.OK, this.context.deleteHostTemplateV2(templateId));

        assertEquals(SessionOutcome.OK, this.context.destroyHostV2(hostId));
        assertEquals(404, this.context.saveHostSettingsV2("missing", "x", "127.0.0.1", 1, 1, "").status());
    }

    @Test
    void observationAndMissingResourcePaths() {
        assertTrue(this.context.metricsFragment().contains("\"sessions\":0"));
        assertNotNull(this.context.overviewJson());
        assertNotNull(this.context.messagesJson(10, null, null));
        assertNotNull(this.context.messagesJsonl(10, null, null));
        assertNotNull(this.context.auditJson(10));

        assertTrue(this.context.sessionsJson().startsWith("["), this.context.sessionsJson());
        assertTrue(this.context.sessionsJson().endsWith("]"), this.context.sessionsJson());
        assertNull(this.context.burst("missing", "{}"));
        assertNull(this.context.previewJson("missing", 0L, 1_000L, 10));
        assertNull(this.context.previewBinary("missing", 0L, 1_000L, 10));
        assertNull(this.context.previewJson("missing", 0L, 1_000L, 10, Set.of(), true));

        assertNull(this.context.alarmsJson("missing"));
        assertNull(this.context.eventsJson("missing"));
        assertNull(this.context.catalogJson("missing"));
        assertNull(this.context.terminalMessagesJson("missing"));

        assertEquals(SessionOutcome.UNKNOWN_SESSION, this.context.deviceConnectV2("missing"));
        assertEquals(SessionOutcome.UNKNOWN_SESSION, this.context.deviceDisconnectV2("missing"));
        assertEquals(SessionOutcome.UNKNOWN_SESSION, this.context.deviceReloadV2("missing"));
        assertEquals(SessionOutcome.UNKNOWN_SESSION, this.context.destroyDeviceV2("missing"));
        assertEquals(SessionOutcome.UNKNOWN_SESSION, this.context.clearExecutionsV2("missing"));
        assertEquals(SessionOutcome.UNKNOWN_SESSION, this.context.setPlanEnabledV2("missing", "p1", true));

        assertNull(this.context.plansV2Json("missing"));
        assertNull(this.context.deviceLinkV2Json("missing"));
        assertNull(this.context.cycleJsonV2("missing"));
        assertTrue(this.context.planExecutionsV2("missing", 10, null, null, null).contains("\"items\":[]"));
        assertEquals(404, this.context.addPlanV2("missing", "{}"));
        assertEquals(404, this.context.updatePlanV2("missing", "p1", "{}"));
        assertEquals(404, this.context.removePlanV2("missing", "p1"));
        assertEquals(404, this.context.addCatalogV2("missing", "svid", "{}"));
        assertEquals(404, this.context.updateCatalogV2("missing", "svid", 1, "{}"));
        assertEquals(404, this.context.removeCatalogV2("missing", "svid", 1));
        assertEquals(404, this.context.pinSvidV2("missing", 1, "1.0"));
        assertEquals(404, this.context.unpinSvidV2("missing", 1));
    }
}
