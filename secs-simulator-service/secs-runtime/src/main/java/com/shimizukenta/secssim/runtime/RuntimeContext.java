package com.shimizukenta.secssim.runtime;

import java.io.IOException;
import java.util.List;

import com.shimizukenta.secssim.api.http.ApiContext;
import com.shimizukenta.secssim.api.http.ApiContextSessionOps.DeviceBatchResult;
import com.shimizukenta.secssim.api.http.ConfigOutcome;
import com.shimizukenta.secssim.api.http.ConfigResult;
import com.shimizukenta.secssim.api.http.DeviceBatch;
import com.shimizukenta.secssim.api.http.DemoDevice;
import com.shimizukenta.secssim.api.http.ParamTemplateSaved;
import com.shimizukenta.secssim.api.http.SessionCreateRequest;
import com.shimizukenta.secssim.api.http.SessionCreated;
import com.shimizukenta.secssim.api.http.SessionOutcome;
import com.shimizukenta.secssim.api.http.TriggerOutcome;
import com.shimizukenta.secssim.api.http.UpdateCheckResult;
import com.shimizukenta.secssim.app.audit.AuditLog;
import com.shimizukenta.secssim.app.event.MessageLog;
import com.shimizukenta.secssim.app.session.SessionManager;
import com.shimizukenta.secssim.app.update.GitHubReleaseFetcher;
import com.shimizukenta.secssim.app.update.ReleaseFetcher;
import com.shimizukenta.secssim.app.update.UpdateCheckOutcome;
import com.shimizukenta.secssim.app.update.UpdateChecker;
import com.shimizukenta.secssim.app.update.UpdateDownloader;
import com.shimizukenta.secssim.app.update.UpdateInfo;

import com.shimizukenta.secssim.store.ConfigRepository;

import com.shimizukenta.secssim.store.PlanExecutionRepository;
import com.shimizukenta.secssim.store.RuntimeStateRepository;
import com.shimizukenta.secssim.store.UiPreferencesRepository;

/**
 * 运行时上下文：{@code ApiContext} 的门面，也是停机时统一关闭后台资源的入口。
 *
 * <p>原来这个类一千二百多行，同时管着健康信息、会话查询、运行时编辑、主机模拟器、
 * 压测线程池和配置读写。现在按"谁拥有状态"拆成多个协作者：</p>
 *
 * <ul>
 *   <li>{@link RuntimeApi}——会话/配置/报文/审计的接口落地（无状态，只查对象调方法）</li>
 *   <li>{@link HostSimRegistry}——主机模拟器的注册、查找、重连与关闭</li>
 *   <li>{@link BurstRunner}——压测线程池、预算与取消</li>
 *   <li>{@link DeviceSessions}——设备实体与会话实例之间的映射</li>
 *   <li>{@link DeviceV2Delegates}——设备运行时编辑、执行台账与链路相位</li>
 *   <li>{@link HostV2Delegates}——主机命名空间、配置区方案库与主机报文</li>
 *   <li>本类——健康信息、停机编排与 {@code ApiContext} 委托</li>
 * </ul>
 *
 * <p>启动流程不在这里：参数解析、播种配置、起 HTTP 服务都在 {@code Bootstrap}。</p>
 */
final class RuntimeContext implements ApiContext, AutoCloseable {

    private final String mode;
    private final String version;
    /**
     * 健康附加字段的<b>求值函数</b>而不是字符串。
     *
     * <p>原先这里存的是启动时算好的字符串，于是 {@code /health} 的 sessions 永远
     * 是启动那一刻的值——3 个会话跑着，健康检查还报 0。改成 Supplier 后每次请求
     * 重新求值。</p>
     */
    private final java.util.function.Supplier<String> extraHealthJson;
    private final Runnable shutdown;
    private final RuntimeApi api;
    private final HostSimRegistry hosts;
    private final ConfigStore configs;
    private final SessionManager sessions;
    private final BurstRunner bursts;
    /** 运行态改动写穿到 runtime.db（钉值、计划启用态、目录编辑、链路相位）。 */
    private final RuntimePersister persister;
    /** 状态通知（SSE 的第二条数据源：设备/主机链路相位、配置变更）。 */
    private final com.shimizukenta.secssim.app.event.NoticeBus notices;
    /** 设备实体与会话实例之间的映射（会话只记配置名，设备 id 经配置名反查）。 */
    private final DeviceSessions devices;
    /** v2 设备域（运行时编辑/台账/链路）的委托。 */
    private final DeviceV2Delegates deviceV2;
    /** 工作台批量动作（启停/重启/删除/同步配置）。 */
    private final DeviceBatchActions batches;
    /** v2 主机命名空间的委托。 */
    private final HostV2Delegates hostV2;
    /** 界面偏好（区域分组）仓储：与设备配置同库，换机器打开界面也一致。 */
    private final UiPreferencesRepository uiPreferences;
    /** 远程更新检查（GitHub Releases，带缓存）；仓库与 API 地址可用系统属性覆盖。 */
    private final UpdateChecker updateChecker;

    /** 发布信息读取器：检查与下载共用同一个（下载要自己校验主机与协议）。 */
    private final ReleaseFetcher releaseFetcher;

    RuntimeContext(String mode, String version, java.util.function.Supplier<String> extraHealthJson, Runnable shutdown,
            SessionManager sessions, SessionLauncher launcher, ConfigStore configs,
            TemplateStore templates, ParamTemplateStore paramTemplates, MessageLog messages,
            AuditLog audit,
            com.shimizukenta.secssim.app.event.EventBus eventBus,
            com.shimizukenta.secssim.app.event.NoticeBus notices,
            com.shimizukenta.secssim.store.HostRepository hostRepository,
            RuntimeStateRepository linkState,
            PlanExecutionRepository planExecutions, ConfigRepository configRepository,
            UiPreferencesRepository uiPreferences) {
        this.mode = mode;
        this.version = version;
        this.extraHealthJson = extraHealthJson;
        this.shutdown = shutdown;
        this.sessions = sessions;
        this.uiPreferences = uiPreferences;

        this.notices = notices;
        this.hosts = new HostSimRegistry(sessions, eventBus, hostRepository, linkState, notices);
        /* 主机实例从配置库装回内存。这一步以前写在 Bootstrap 里，装进了一个随后就被
           丢掉的注册表——真正对外提供服务的这个注册表是空的，重启后主机详情 404、
           连接/发送全都找不到实例。放在这里才算真的装上。 */
        this.hosts.loadPersisted();

        this.configs = configs;
        this.bursts = new BurstRunner(sessions, this.hosts);
        this.devices = new DeviceSessions(sessions, launcher, configs);
        this.persister = new RuntimePersister(linkState, this.devices::deviceIdOf);
        this.api = new RuntimeApi(sessions, launcher, configs, templates, paramTemplates, messages, audit,
                this.hosts, this.bursts, this.persister, this.devices);
        this.deviceV2 = new DeviceV2Delegates(this.api, this.devices, linkState, planExecutions,
                this.persister, configRepository);
        this.batches = new DeviceBatchActions(this.deviceV2, this.devices, this.api, configs);
        this.hostV2 = new HostV2Delegates(this.hosts, hostRepository, this.bursts, messages);
        this.releaseFetcher = new GitHubReleaseFetcher(
                System.getProperty("secssim.update.apiBase", GitHubReleaseFetcher.DEFAULT_API_BASE));
        this.updateChecker = new UpdateChecker(
                System.getProperty("secssim.update.repo", UpdateChecker.DEFAULT_REPO),
                this.version,
                this.releaseFetcher);
    }

    /**
     * 关闭上下文持有的后台资源：主机模拟器连接、在跑的压测与压测执行器。
     *
     * <p>以前停机只关会话与 HTTP，host-sim 的连接与采集线程、以及最多 2 个
     * 压测线程（可能在 {@code Thread.sleep} 里等 5 分钟）都靠 JVM 退出兜底。
     * 嵌入/测试宿主里这就变成泄漏。</p>
     */
    @Override
    public void close() {
        this.hosts.close();
        this.bursts.close();
    }

    @Override
    public String mode() {
        return this.mode;
    }

    @Override
    public String version() {
        return this.version;
    }

    @Override
    public String extraHealthJson() {
        return this.extraHealthJson.get();
    }

    @Override
    public void requestShutdown() {
        this.shutdown.run();
    }

    /* ---------- 会话查询 ---------- */

    @Override
    public String sessionsJson() {
        return this.api.sessionsJson();
    }

    @Override
    public String previewJson(String sessionId, long fromMs, long toMs, int buckets) {
        return this.api.previewJson(sessionId, fromMs, toMs, buckets);
    }

    @Override
    public String previewJson(String sessionId, long fromMs, long toMs, int buckets,
                              java.util.Set<Integer> svids, boolean withEvents) {
        return this.api.previewJson(sessionId, fromMs, toMs, buckets, svids, withEvents);
    }

    @Override
    public String previewJson(String sessionId, long fromMs, long toMs, int buckets,
                              java.util.Set<Integer> svids, boolean withEvents, String planId) {
        return this.api.previewJson(sessionId, fromMs, toMs, buckets, svids, withEvents, planId);
    }

    @Override
    public byte[] previewBinary(String sessionId, long fromMs, long toMs, int buckets) {
        return this.api.previewBinary(sessionId, fromMs, toMs, buckets);
    }

    /* ---------- 手动触发 ---------- */
    /* v1 的 HTTP 触发端点已删；RuntimeApi.triggerCeid/triggerAlarm 仍由
       DeviceV2Delegates 的 v2 实现复用（v2 加台账/解析后落到这两个方法）。 */

    @Override
    public String alarmsJson(String sessionId) {
        return this.api.alarmsJson(sessionId);
    }

    @Override
    public String terminalMessagesJson(String sessionId) {
        return this.api.terminalMessagesJson(sessionId);
    }

    @Override
    public String catalogJson(String sessionId) {
        return this.api.catalogJson(sessionId);
    }

    @Override
    public String eventsJson(String sessionId) {
        return this.api.eventsJson(sessionId);
    }

    /* ---------- 报文与审计 ---------- */

    @Override
    public String messagesJson(int limit, String sessionId, String direction) {
        return this.api.messagesJson(limit, sessionId, direction);
    }

    @Override
    public String messagesJson(int limit, String sessionId, String direction,
                               long beforeMs, Integer stream, Integer function) {
        return this.api.messagesJson(limit, sessionId, direction, beforeMs, stream, function);
    }

    @Override
    public String messagesJsonl(int limit, String sessionId, String direction) {
        return this.api.messagesJsonl(limit, sessionId, direction);
    }

    @Override
    public String messagesJsonl(int limit, String sessionId, String direction,
                                long beforeMs, Integer stream, Integer function) {
        return this.api.messagesJsonl(limit, sessionId, direction, beforeMs, stream, function);
    }

    @Override
    public String messagesJson(com.shimizukenta.secssim.api.http.MessageQuery query) {
        return this.api.messagesJson(query);
    }

    @Override
    public String messagesJsonl(com.shimizukenta.secssim.api.http.MessageQuery query) {
        return this.api.messagesJsonl(query);
    }

    @Override
    public String auditJson(int limit) {
        return this.api.auditJson(limit);
    }

    @Override
    public String auditJson(int limit, String action, String actor) {
        return this.api.auditJson(limit, action, actor);
    }

    @Override
    public String auditJson(int limit, String action, String actor, long beforeMs) {
        return this.api.auditJson(limit, action, actor, beforeMs);
    }

    @Override
    public String sendSml(String sessionId, String sml) throws IOException {
        return this.api.sendSml(sessionId, sml);
    }

    /* ---------- 会话生命周期 ---------- */

    @Override
    public SessionCreated createSession(SessionCreateRequest request) {
        return this.api.createSession(request);
    }

    @Override
    public SessionOutcome closeSession(String sessionId) {
        return this.api.closeSession(sessionId);
    }

    @Override
    public SessionOutcome reloadSession(String sessionId) {
        /* 重载会换掉会话的通信器与值来源，正在跑的压测还抓着旧的：
           继续发报只会打到一个已关闭的会话上，统计也会和新的互相覆盖。
           先取消（cancel 是幂等的，没有在跑直接返回）。 */
        this.bursts.cancel(sessionId);
        return this.api.reloadSession(sessionId);
    }

    /* ---------- 主机模拟器 ---------- */

    @Override
    public SessionOutcome openHostSim(String sessionId) {
        /* v1 兼容：session 只在创建瞬间解析成目标地址，此后主机与设备再无关系 */
        return this.hosts.openForSession(sessionId, null, null).outcome();
    }

    @Override
    public SessionOutcome openHostSim(String sessionId, String targetJson) {
        return this.hosts.openForSession(sessionId, targetJson, null).outcome();
    }

    @Override
    public SessionOutcome openHostSim(String sessionId, String targetJson, String hostId) {
        /* v1 的 hostId 参数被持久 ULID 取代：忽略并按新实例创建 */
        return this.hosts.openForSession(sessionId, targetJson, null).outcome();
    }

    @Override
    public SessionOutcome closeHostSim(String sessionId) {
        /* v1:断开以会话名建的主机实例 */
        return this.hosts.disconnectByName(sessionId);
    }

    @Override
    public SessionOutcome closeHostSimById(String hostId) {
        /* v1 的「断开实例」= 3.0 的 disconnect（实例保留，可重连） */
        SessionOutcome outcome = this.hosts.disconnectById(hostId);
        /* 在跑的压测也该停下（否则一直对着已断开的连接重试） */
        this.bursts.cancelHost(hostId);
        return outcome;
    }

    @Override
    public String hostSimJson(String sessionId) {
        return this.hosts.jsonOfSession(sessionId);
    }

    @Override
    public String hostSimsJson() {
        return this.hosts.allJson();
    }

    @Override
    public String hostSimJsonById(String hostId) {
        return this.hosts.jsonById(hostId);
    }

    @Override
    public String sendHostSmlById(String hostId, String sml) throws IOException {
        return this.hosts.sendById(hostId, sml);
    }

    @Override
    public com.shimizukenta.secssim.api.http.CollectorResult setHostSimCollectorById(
            String hostId, String requestJson) {
        return this.hosts.setCollectorById(hostId, requestJson);
    }

    @Override
    public com.shimizukenta.secssim.api.http.CollectorResult hostSimCollectorCommandById(
            String hostId, boolean start) {
        return this.hosts.commandById(hostId, start);
    }

    @Override
    public com.shimizukenta.secssim.api.http.CollectorResult hostSimCollectorCommandById(
            String hostId, boolean start, String planId) {
        return this.hosts.commandById(hostId, start, planId);
    }

    @Override
    public String hostSimCollectorJsonById(String hostId) {
        return this.hosts.collectorJsonById(hostId);
    }

    @Override
    public String sendHostSml(String sessionId, String sml) throws IOException {
        return this.hosts.sendBySession(sessionId, sml);
    }

    @Override
    public com.shimizukenta.secssim.api.http.CollectorResult setHostSimCollector(
            String sessionId, String requestJson) {
        return this.hosts.setCollectorBySession(sessionId, requestJson);
    }

    @Override
    public com.shimizukenta.secssim.api.http.CollectorResult hostSimCollectorCommand(
            String sessionId, boolean start) {
        return this.hosts.commandBySession(sessionId, start);
    }

    @Override
    public String hostSimCollectorJson(String sessionId) {
        return this.hosts.collectorJsonBySession(sessionId);
    }

    @Override
    public String configRevisionsV2(String name, int limit) {
        return this.configs.revisionsJson(name, limit);
    }

    @Override
    public String configRevisionV2(String name, long revision) {
        return this.configs.revisionJson(name, revision);
    }

    @Override
    public ConfigResult revertConfigV2(String name, long revision, Long expectedModifiedMs) {
        return this.api.revertConfigV2(name, revision, expectedModifiedMs);
    }

    /* ---------- 3.0 M4：事件编排执行台账 ---------- */

    @Override
    public String planExecutionsV2(String deviceId, int limit, String planId,
                                   String status, String dryRun) {
        return this.deviceV2.planExecutionsV2(deviceId, limit, planId, status, dryRun);
    }

    @Override
    public SessionOutcome clearExecutionsV2(String deviceId) {
        return this.deviceV2.clearExecutionsV2(deviceId);
    }

    @Override
    public TriggerOutcome stepPlanV2(String deviceId, String planId) {
        return this.deviceV2.stepPlanV2(deviceId, planId);
    }

    @Override
    public SessionOutcome setPlanEnabledV2(String deviceId, String planId, boolean enabled) {
        return this.deviceV2.setPlanEnabledV2(deviceId, planId, enabled);
    }

    /* ---------- 3.3 v2：工艺周期（2026-11-16 设计 §2.4） ---------- */

    @Override
    public String cycleJsonV2(String deviceId) {
        return this.deviceV2.cycleJsonV2(deviceId);
    }

    @Override
    public SessionOutcome cycleStartV2(String deviceId) {
        return this.deviceV2.cycleStartV2(deviceId);
    }

    @Override
    public SessionOutcome cycleStopV2(String deviceId) {
        return this.deviceV2.cycleStopV2(deviceId);
    }

    @Override
    public ApiContext.SectionsApplyResult applySectionsV2(String deviceId, java.util.List<String> sections) {
        RuntimeApi.SectionsApply result = this.api.applySections(deviceId, sections);
        return new ApiContext.SectionsApplyResult(result.status(), result.json());
    }

    /* ---------- 3.0 v2：设备运行时（设计 §2.5） ---------- */

    @Override
    public String plansV2Json(String deviceId) {
        return this.deviceV2.plansV2Json(deviceId);
    }

    @Override
    public int addPlanV2(String deviceId, String planJson) {
        return this.deviceV2.addPlanV2(deviceId, planJson);
    }

    @Override
    public int updatePlanV2(String deviceId, String planId, String planJson) {
        return this.deviceV2.updatePlanV2(deviceId, planId, planJson);
    }

    @Override
    public int removePlanV2(String deviceId, String planId) {
        return this.deviceV2.removePlanV2(deviceId, planId);
    }

    @Override
    public int addCatalogV2(String deviceId, String kind, String bodyJson) {
        return this.deviceV2.addCatalogV2(deviceId, kind, bodyJson);
    }

    @Override
    public int updateCatalogV2(String deviceId, String kind, int key, String bodyJson) {
        return this.deviceV2.updateCatalogV2(deviceId, kind, key, bodyJson);
    }

    @Override
    public int removeCatalogV2(String deviceId, String kind, int key) {
        return this.deviceV2.removeCatalogV2(deviceId, kind, key);
    }

    @Override
    public int pinSvidV2(String deviceId, int svid, String valueJson) {
        return this.deviceV2.pinSvidV2(deviceId, svid, valueJson);
    }

    @Override
    public int unpinSvidV2(String deviceId, int svid) {
        return this.deviceV2.unpinSvidV2(deviceId, svid);
    }

    @Override
    public String sendSmlV2(String deviceId, String sml) throws IOException {
        return this.deviceV2.sendSmlV2(deviceId, sml);
    }

    @Override
    public TriggerOutcome triggerCeidV2(String deviceId, int ceid) {
        return this.deviceV2.triggerCeidV2(deviceId, ceid);
    }

    @Override
    public TriggerOutcome triggerAlarmV2(String deviceId, int alid, boolean set,
                                         String text, int category) {
        return this.deviceV2.triggerAlarmV2(deviceId, alid, set, text, category);
    }

    @Override
    public String alarmsJsonV2(String deviceId) {
        return this.deviceV2.alarmsJsonV2(deviceId);
    }

    /* ---------- 编辑占用（协作提示，内存态） ---------- */

    /** 「谁正在编辑哪台设备」：只放内存，重启即清空（ADR-0023）。 */
    private final EditingRegistry editing = new EditingRegistry();

    @Override
    public String editingListJson() {
        return this.editing.listJson(System.currentTimeMillis());
    }

    @Override
    public String editingClaimJson(String device, String actor) {
        return this.editing.claimJson(device, actor, System.currentTimeMillis());
    }

    @Override
    public void editingRelease(String device, String actor) {
        this.editing.release(device, actor);
    }

    /* ---------- 3.0 v2：设备链路（设计 §2.5） ---------- */

    @Override
    public String deviceLinkV2Json(String deviceId) {
        return this.deviceV2.deviceLinkV2Json(deviceId);
    }

    @Override
    public SessionOutcome deviceConnectV2(String deviceId) {
        return this.deviceV2.deviceConnectV2(deviceId);
    }

    @Override
    public SessionOutcome deviceDisconnectV2(String deviceId) {
        return this.deviceV2.deviceDisconnectV2(deviceId);
    }

    @Override
    public SessionOutcome deviceOnlineV2(String deviceId, boolean online) {
        return this.deviceV2.deviceOnlineV2(deviceId, online);
    }

    @Override
    public SessionOutcome deviceReloadV2(String deviceId) {
        return this.deviceV2.deviceReloadV2(deviceId);
    }

    @Override
    public SessionOutcome destroyDeviceV2(String deviceId) {
        /* 销毁 = 释放端口、移出注册表、清运行态；设备实体与配置正文保留 */
        return this.devices.sessionIdOf(deviceId)
                .map(this.api::closeSession)
                .orElse(SessionOutcome.UNKNOWN_SESSION);
    }

    @Override
    public DeviceBatchResult batchDevicesV2(String action, java.util.List<String> devices,
                                            String source, int portBase, int deviceIdBase) {
        return this.batches.run(action, devices, source, portBase, deviceIdBase);
    }

    /* ---------- 3.0 v2：主机独立命名空间（设计 §2.5） ---------- */

    @Override
    public String hostsV2Json() {
        return this.hostV2.hostsV2Json();
    }

    @Override
    public HostOpenResult openHostV2(String name, String host, int port, int deviceId, boolean autoReconnect) {
        return this.hostV2.openHostV2(name, host, port, deviceId, autoReconnect, true);
    }

    @Override
    public HostOpenResult openHostV2(String name, String host, int port, int deviceId,
                                     boolean autoReconnect, boolean connect) {
        return this.hostV2.openHostV2(name, host, port, deviceId, autoReconnect, connect);
    }

    @Override
    public HostOpenResult openHostV2(String name, String host, int port, int deviceId,
                                     boolean autoReconnect, boolean connect, String protocol) {
        return this.hostV2.openHostV2(name, host, port, deviceId, autoReconnect, connect, protocol);
    }

    @Override
    public SessionOutcome saveHostV2(String hostId, String name, String host, int port, int deviceId) {
        return this.hostV2.saveHostV2(hostId, name, host, port, deviceId);
    }

    @Override
    public ApiContext.HostSaveResult saveHostSettingsV2(String hostId, String name, String host,
            int port, int deviceId) {
        return this.saveHostSettingsV2(hostId, name, host, port, deviceId, null);
    }

    @Override
    public ApiContext.HostSaveResult saveHostSettingsV2(String hostId, String name, String host,
            int port, int deviceId, String protocol) {
        HostV2Delegates.SettingsSave save = this.hostV2.saveSettingsV2(
                hostId, name, host, port, deviceId, protocol);
        if (save.outcome() == SessionOutcome.UNKNOWN_SESSION) {
            return new ApiContext.HostSaveResult(404, "{\"ok\":false,\"error\":\"host-not-found\"}");
        }
        if (save.outcome() != SessionOutcome.OK) {
            return new ApiContext.HostSaveResult(500, "{\"ok\":false,\"error\":\"save-failed\"}");
        }
        StringBuilder sb = new StringBuilder("{\"ok\":true,\"changed\":[");
        for (int i = 0; i < save.changed().size(); i += 1) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(RuntimeJson.escape(save.changed().get(i))).append('"');
        }
        sb.append("],\"needsReconnect\":").append(save.needsReconnect())
                .append(",\"settingRevision\":").append(save.settingRevision())
                .append(",\"appliedRevision\":").append(save.appliedRevision())
                .append('}');
        return new ApiContext.HostSaveResult(200, sb.toString());
    }

    @Override
    public String hostV2Json(String hostId) {
        return this.hostV2.hostV2Json(hostId);
    }

    @Override
    public SessionOutcome destroyHostV2(String hostId) {
        return this.hostV2.destroyHostV2(hostId);
    }

    @Override
    public SessionOutcome hostConnectV2(String hostId) {
        return this.hostV2.hostConnectV2(hostId);
    }

    @Override
    public SessionOutcome hostDisconnectV2(String hostId) {
        return this.hostV2.hostDisconnectV2(hostId);
    }

    @Override
    public SessionOutcome hostApplyV2(String hostId) {
        return this.hostV2.hostApplyV2(hostId);
    }

    @Override
    public String hostSendV2(String hostId, String sml) {
        return this.hostV2.hostSendV2(hostId, sml);
    }

    @Override
    public String hostVariablesRefreshV2(String hostId) {
        return this.hostV2.hostVariablesRefreshV2(hostId);
    }

    @Override
    public boolean hostVariableDeclareV2(String hostId, int svid, String type) {
        return this.hostV2.hostVariableDeclareV2(hostId, svid, type);
    }

    @Override
    public String hostVariablesV2(String hostId) {
        return this.hostV2.hostVariablesV2(hostId);
    }

    @Override
    public String hostTemplatesJson() {
        return this.hostV2.hostTemplatesJson();
    }

    /* ---------- v2：主机配置区方案库（Trace / S1F3 采集，落 config.db） ---------- */

    @Override
    public String hostPlansV2Json(String hostId, String kind) {
        return this.hostV2.hostPlansV2Json(hostId, kind);
    }

    @Override
    public SessionOutcome saveHostPlanV2(String hostId, String kind, String planId, String body) {
        return this.hostV2.saveHostPlanV2(hostId, kind, planId, body);
    }

    @Override
    public SessionOutcome deleteHostPlanV2(String hostId, String kind, String planId) {
        return this.hostV2.deleteHostPlanV2(hostId, kind, planId);
    }

    @Override
    public SessionOutcome createHostTemplateV2(String id, String name, String host, int port,
                                               int deviceId, String note) {
        return this.hostV2.createHostTemplateV2(id, name, host, port, deviceId, note);
    }

    @Override
    public SessionOutcome deleteHostTemplateV2(String id) {
        return this.hostV2.deleteHostTemplateV2(id);
    }

    @Override
    public String hostMessagesV2(String hostId, int limit) {
        return this.hostV2.hostMessagesV2(hostId, limit);
    }

    /* ---------- 总览与压测 ---------- */

    @Override
    public String overviewJson() {
        return this.api.overviewJson();
    }

    /**
     * {@inheritDoc}
     *
     * <p>SSE 连接/队列/丢帧由 HTTP 层补——运行时只回它能算的：平台线程数、
     * 会话数、运行态落库失败累计。线程数取全量堆栈的键数而不是
     * {@code Thread.activeCount()}（后者只是估算，且只数当前线程组）；
     * 虚拟线程不在其中，这里报的是平台线程。</p>
     */
    @Override
    public String metricsFragment() {
        return ",\"threads\":" + Thread.getAllStackTraces().size()
                + ",\"sessions\":" + this.sessions.list().size()
                + ",\"persistFailures\":" + RuntimePersister.persistFailures();
    }

    @Override
    public UpdateCheckResult updateCheck(boolean force) {
        UpdateCheckOutcome outcome = this.updateChecker.check(force);
        return new UpdateCheckResult(outcome.status(), outcome.json());
    }

    @Override
    public UpdateCheckResult updateDownload(String assetName) {
        java.util.Optional<UpdateInfo> info = this.updateChecker.info();
        if (info.isEmpty()) {
            return new UpdateCheckResult(502, UpdateDownloader.errorJson("读不到发布信息，无法下载"));
        }
        try {
            UpdateDownloader.Result result = UpdateDownloader.download(this.releaseFetcher, info.get(),
                    assetName, this.configs.workDir());
            return new UpdateCheckResult(200, UpdateDownloader.toJson(result));
        } catch (IOException e) {
            /* 下载失败按上游不可达处理：界面会原样把原因显示出来，用户可以再点一次 */
            return new UpdateCheckResult(502, UpdateDownloader.errorJson(
                    e.getMessage() == null || e.getMessage().isBlank() ? "下载失败" : e.getMessage()));
        }
    }

    @Override
    public String burst(String sessionId, String requestJson) {
        return this.bursts.burst(sessionId, requestJson);
    }

    @Override
    public String burstHost(String hostId, String requestJson) {
        return this.bursts.burstHost(hostId, requestJson);
    }

    /* ---------- 配置与模板 ---------- */

    @Override
    public String configPreviewJson(String text, long fromMs, long toMs, int buckets) {
        return this.api.configPreviewJson(text, fromMs, toMs, buckets);
    }

    @Override
    public String configPreviewJson(String text, long fromMs, long toMs, int buckets,
                                    java.util.Set<Integer> svids, boolean withEvents) {
        return this.api.configPreviewJson(text, fromMs, toMs, buckets, svids, withEvents);
    }

    @Override
    public String configsJson() {
        return this.api.configsJson();
    }

    @Override
    public String regionsJson() {
        return this.uiPreferences.regionsJson();
    }

    @Override
    public boolean saveRegions(String json) {
        this.uiPreferences.saveRegionsJson(json);
        return true;
    }

    @Override
    public ApiContext.ConfigSnapshot configSnapshot(String name) {
        return this.api.configSnapshot(name);
    }

    @Override
    public String configText(String name) {
        return this.api.configText(name);
    }

    @Override
    public List<String> validateConfig(String text) {
        return this.api.validateConfig(text);
    }

    @Override
    public ConfigResult saveConfig(String name, String text) {
        ConfigResult result = this.api.saveConfig(name, text);
        this.announceConfig(name, "save", result);
        return result;
    }

    @Override
    public ApiContext.SectionSaveResult saveConfigSections(String name, String body,
                                                           Long expectedModifiedMs, boolean confirmOverwrite) {
        RuntimeApi.SectionsSave result = this.api.saveSections(name, body, expectedModifiedMs, confirmOverwrite);
        if (result.status() == 200 && !result.json().contains("\"changed\":[]")) {
            this.announceConfig(name, "save-section", ConfigResult.ok());
        }
        return new ApiContext.SectionSaveResult(result.status(), result.json());
    }

    @Override
    public ConfigResult saveConfig(String name, String text, Long expectedModifiedMs) {
        ConfigResult result = this.api.saveConfig(name, text, expectedModifiedMs);
        this.announceConfig(name, "save", result);
        return result;
    }

    /**
     * 配置改了要让别的窗口知道（{@code event: config-changed}）。
     *
     * <p>3.0 有「同一份配置在设备页与配置页各开一个编辑器」的用法，
     * 没有这条通知就只能靠用户自己点「重新载入」发现内容变了。</p>
     */
    private void announceConfig(String name, String action, ConfigResult result) {
        if (result == null || result.outcome() != ConfigOutcome.OK || name == null) {
            return;
        }
        this.notices.publish(new com.shimizukenta.secssim.app.event.NoticeEvent(
                name, com.shimizukenta.secssim.app.event.NoticeEvent.CONFIG_CHANGED,
                "{\"name\":\"" + name.replace("\\", "\\\\").replace("\"", "\\\"")
                        + "\",\"action\":\"" + action + "\"}",
                System.currentTimeMillis()));
    }

    @Override
    public Long configModifiedMs(String name) {
        return this.api.configModifiedMs(name);
    }

    @Override
    public ConfigResult createConfig(String name) {
        ConfigResult result = this.api.createConfig(name);
        this.announceConfig(name, "create", result);
        return result;
    }

    @Override
    public ConfigResult createConfig(String name, String templateId) {
        ConfigResult result = this.api.createConfig(name, templateId);
        this.announceConfig(name, "create", result);
        return result;
    }

    @Override
    public DeviceBatch.Result createDevicesBatch(DeviceBatch.Request request) {
        DeviceBatch.Result result = this.api.createDevicesBatch(request);
        /* 逐台通知：别处开着的清单页要能一台一台地冒出来，而不是等下一次轮询 */
        for (DeviceBatch.Created created : result.created()) {
            this.announceConfig(created.name(), "create", ConfigResult.ok());
        }
        return result;
    }

    @Override
    public DemoDevice.Result createDemoDevices(String kind) {
        DemoDevice.Result result = this.api.createDemoDevices(kind);
        for (DemoDevice.Created created : result.created()) {
            this.announceConfig(created.name(), "create", ConfigResult.ok());
        }
        return result;
    }

    @Override
    public ConfigResult deleteConfig(String name) {
        ConfigResult result = this.api.deleteConfig(name);
        /* 别处开着的清单页要跟着把这一行去掉：删配置与"保存"一样会改目录内容 */
        this.announceConfig(name, "delete", result);
        return result;
    }

    @Override
    public String configTemplatesJson() {
        return this.api.configTemplatesJson();
    }

    @Override
    public String templatesJson() {
        return this.api.templatesJson();
    }

    @Override
    public java.util.Optional<String> templateText(String id) {
        return this.api.templateText(id);
    }

    @Override
    public ConfigResult saveTemplate(String id, String text) {
        return this.api.saveTemplate(id, text);
    }

    @Override
    public ConfigResult deleteTemplate(String id) {
        return this.api.deleteTemplate(id);
    }

    /* ---------- 参数模板库 ---------- */

    @Override
    public String paramTemplatesJson() {
        return this.api.paramTemplatesJson();
    }

    @Override
    public ParamTemplateSaved saveParamTemplate(String id, String name, String description, String body) {
        return this.api.saveParamTemplate(id, name, description, body);
    }

    @Override
    public ConfigResult deleteParamTemplate(String id) {
        return this.api.deleteParamTemplate(id);
    }
}
