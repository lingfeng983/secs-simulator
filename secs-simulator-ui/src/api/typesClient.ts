/**
 * 后端客户端接口与 v2 域接口（由 types.ts 按类型重导出，对外入口不变）。
 */

import type {
  ActiveAlarm,
  AuditEntryView,
  AuditFilters,
  BurstAccepted,
  BurstRequest,
  BurstStatus,
  Catalog,
  CollectorConfigInput,
  CollectorState,
  ConfigEntry,
  ConfigProblems,
  ConfigSaveResult,
  ConfigSectionApplyResult,
  ConfigSectionName,
  ConfigSectionSaveResult,
  ConfigTemplateEntry,
  ConfigTextSnapshot,
  CycleRuntimeView,
  DeviceBatchAction,
  DeviceBatchActionOptions,
  DeviceBatchActionOutcome,
  DeviceBatchParams,
  DeviceBatchResult,
  DeviceLinkState,
  EditingClaim,
  DemoDeviceResult,
  EventPlanView,
  Health,
  HostPlan,
  MessageHistoryOptions,
  MessagePage,
  OverviewRow,
  PreviewData,
  RuntimeCatalogKind,
  RuntimeCatalogPayload,
  SentMessageResult,
  SessionBulkParams,
  SessionBulkResult,
  SessionOverrides,
  SessionSummary,
  UiRegions,
  UpdateStatus,
  UpdateDownloadResult,
} from './types';

/**
 * 后端客户端接口。
 *
 * <p>实现按域拆在 {@code api/sessions.ts}、{@code api/configs.ts}、
 * {@code api/messages.ts}、{@code api/hostsim.ts}，由 {@code api/index.ts}
 * 的 {@code createClient()} 合并成这一个对象。</p>
 *
 * <p>3.0 v2 的两块（主机域、参数模板域）各自是独立接口，再由这里继承过来：
 * 域模块用 {@code Pick<接口, ...>} 约束自己，少写一个方法就是编译错误——
 * 不像以前那样把两段塞进同一个 interface 名里，第二段谁都没约束。</p>
 */
export interface ApiClient extends ApiClientHostsV2, ApiClientParamTemplates {
  health(): Promise<Health>;
  sessions(): Promise<SessionSummary[]>;
  /** 新建会话；config 为 demo 或配置目录下的文件名。 */
  createSession(config: string, overrides?: SessionOverrides): Promise<number>;
  bulkSessions(params: SessionBulkParams): Promise<SessionBulkResult>;
  /** 工作台批量动作：一次请求、逐项结果（批量新建见 bulkSessions）。 */
  batchDevices(
    action: DeviceBatchAction,
    devices: readonly string[],
    options?: DeviceBatchActionOptions,
  ): Promise<DeviceBatchActionOutcome>;
  /** 断开链路：端口释放、主机连接断开，但设备仍留在列表里可再连（3.0「关闭」语义）。 */
  closeSession(sessionId: string): Promise<number>;
  /** 重新建链（断开态的会话对象复用，模型/钉值/计划启用态原样恢复）。 */
  connectDevice(deviceId: string): Promise<number>;
  /**
   * 手动把设备置为在线 / 离线（GEM 里等价于主机发 S1F17 / S1F15）。
   *
   * <p>只改控制状态，不动链路：离线后 S6F11 / S6F1 立刻停发，在线后按计划恢复。
   * 链路没建立时后端回 409（没有主机就没有"在线"可言）。</p>
   */
  setDeviceOnline(deviceId: string, online: boolean): Promise<number>;
  /**
   * 设备链路状态（相位 / 控制状态 / 最近错误）。
   *
   * <p>设备从来没启动过时后端回 404，这里返回 {@code null}——
   * 「没启动过」是诊断里的一个明确结论，不该当成错误。</p>
   */
  deviceLink(deviceId: string): Promise<DeviceLinkState | null>;
  /**
   * 谁正在编辑哪些设备（协作提示，不是锁）。
   *
   * <p>配置页在打开期间定期声明，清单用它给被他人编辑的设备打标记；
   * 45 秒没有续期的声明会自动消失。</p>
   */
  editingList(): Promise<EditingClaim[]>;
  /** 声明我在编辑这台设备（心跳续期）。 */
  claimEditing(device: string): Promise<number>;
  /** 撤销我的编辑声明（重复调用无害）。 */
  releaseEditing(device: string): Promise<number>;
  /** 按配置重载会话。 */
  reloadSession(sessionId: string): Promise<number>;
  trigger(sessionId: string, ceid: number): Promise<number>;
  alarm(sessionId: string, alid: number, set: boolean, text: string, category: number): Promise<number>;
  /**
   * 当前活动报警清单（服务端权威快照，按 ALID 升序）。
   *
   * <p>页面刷新/换设备时拉一次打底，之后用 SSE 的 {@code alarm} 通知做增量：
   * 置位就往列表里加，清除就删——不依赖"本会话收到过哪些通知"。</p>
   */
  activeAlarms(sessionId: string): Promise<ActiveAlarm[]>;
  /** SVID / RPTID / CEID 目录。 */
  catalog(sessionId: string): Promise<Catalog>;
  /** 运行时新增一条目录定义（只作用于当前运行，重载后恢复配置）。 */
  addCatalogEntry(deviceId: string, kind: RuntimeCatalogKind, body: RuntimeCatalogPayload): Promise<number>;
  /** 运行时改写一条目录定义。 */
  updateCatalogEntry(deviceId: string, kind: RuntimeCatalogKind, key: number, body: RuntimeCatalogPayload): Promise<number>;
  /** 运行时删除一条目录定义。 */
  removeCatalogEntry(deviceId: string, kind: RuntimeCatalogKind, key: number): Promise<number>;
  /** 钉住一个状态变量的值（覆盖值定义，直到取消或重载）。 */
  pinSvidValue(deviceId: string, svid: number, value: number): Promise<number>;
  /** 取消钉值，回到配置的值定义。 */
  unpinSvidValue(deviceId: string, svid: number): Promise<number>;
  preview(sessionId: string, fromMs: number, toMs: number, buckets: number, svids?: number[], withEvents?: boolean, planId?: string): Promise<PreviewData>;
  /** 最近审计记录。 */
  audit(limit: number, filters?: AuditFilters): Promise<AuditEntryView[]>;
  /** 事件编排列表。 */
  events(sessionId: string): Promise<EventPlanView[]>;
  /** 运行时启用/禁用一个计划。 */
  setEventEnabled(sessionId: string, planId: string, enabled: boolean): Promise<number>;
  /** 工艺周期运行态（M3）；设备未启动返回 null。 */
  cycle(deviceId: string): Promise<CycleRuntimeView | null>;
  /** 启动工艺周期；409 = 设备离线 / 没有 cycle 段。 */
  cycleStart(deviceId: string): Promise<number>;
  /** 停止工艺周期。 */
  cycleStop(deviceId: string): Promise<number>;
  /** 手动发送一条 SML 报文。 */
  sendSml(sessionId: string, sml: string): Promise<SentMessageResult>;
  /** 最近报文历史；session/direction 为空串表示全部。 */
  messages(sessionId: string, direction: string, limit: number, opts?: MessageHistoryOptions): Promise<MessagePage>;
  /** 配置目录列表。 */
  configs(): Promise<ConfigEntry[]>;
  /** 设备/主机的区域分组（落 config.db；换机器打开界面也一致）。 */
  regions(): Promise<UiRegions>;
  /**
   * 检查 GitHub 上是否有新版本。
   *
   * <p>只查最新 Release 并比较版本，不下载也不安装；后端会缓存结果，
   * {@code refresh=true} 跳过缓存强制刷新。</p>
   */
  checkUpdate(refresh?: boolean): Promise<UpdateStatus>;
  /**
   * 把最新发布里的 Windows 安装包下载到后端工作目录（只下载，不安装）。
   *
   * <p>失败时抛 {@code ApiError}，{@code message} 是后端给的人话原因
   * （大小与发布页不一致、不是这次发布里的产物……）。</p>
   */
  downloadUpdateAsset(asset: string): Promise<UpdateDownloadResult>;
  /** 覆盖保存区域分组。 */
  saveRegions(regions: UiRegions): Promise<void>;
  /** 新建一份配置；templateId 缺省是空骨架，其余取内置设备模板目录里的 id。 */
  createConfig(name: string, templateId?: string): Promise<number>;
  /**
   * 批量新建设备：一台一份配置，名字 = 前缀 + 序号，Device ID 恒为 0。
   *
   * <p>设备名重复整批拒绝（后端回 409，{@code conflicts} 列出撞上的名字），
   * 不会留下半批设备。</p>
   */
  createDevicesBatch(params: DeviceBatchParams): Promise<DeviceBatchResult>;
  /**
   * 创建演示设备：用内置演示配置建一台能直接看到数据在动的设备。
   *
   * <p>名字与端口由后端挑没被占用的；只入库不启动。{@code kind} 留空 =
   * 每种演示各建一台。</p>
   */
  createDemoDevices(kind?: string): Promise<DemoDeviceResult>;
  /** 删掉一台设备（软删，后端先停会话）；404 = 本来就没有。 */
  deleteConfig(name: string): Promise<number>;
  /** 内置设备模板目录（新建配置的选型列表）。 */
  configTemplates(): Promise<ConfigTemplateEntry[]>;
  /** 内置 + 自定义模板。 */
  templates(): Promise<ConfigTemplateEntry[]>;
  /** 模板原文。 */
  templateText(id: string): Promise<string | null>;
  /** 新建自定义模板。 */
  createTemplate(id: string, text: string): Promise<number>;
  /** 更新自定义模板。 */
  updateTemplate(id: string, text: string): Promise<number>;
  /** 删除自定义模板。 */
  deleteTemplate(id: string): Promise<number>;
  /** 读一份配置的原文(带 modifiedMs 快照,保存时经 If-Match 带回做并发保护)。 */
  configText(name: string): Promise<ConfigTextSnapshot>;
  /** 只校验不落盘。 */
  validateConfig(name: string, text: string): Promise<ConfigProblems>;
  /** 校验通过后落盘;expectedModifiedMs 非空时经 If-Match 做并发保护,被改过回 409。 */
  saveConfig(name: string, text: string, expectedModifiedMs?: number | null): Promise<ConfigSaveResult>;
  /**
   * 按段保存：body 只带本页拥有的片段（{@code {cycle: {...}}}）。
   *
   * <p>服务端按段替换、整份编译、跑守卫后落盘，回实际变化的段与影响级别。
   * confirmOverwrite = 已确认「配置常量覆盖 S2F15 写入值」。</p>
   */
  saveConfigSections(
    name: string,
    sections: Partial<Record<ConfigSectionName, unknown>>,
    expectedModifiedMs?: number | null,
    confirmOverwrite?: boolean,
  ): Promise<ConfigSectionSaveResult>;
  /** 把刚保存的段应用到正在跑的这台设备（不断链，按段最小生效）。 */
  applyConfigSections(deviceId: string, sections: readonly ConfigSectionName[]): Promise<ConfigSectionApplyResult>;
  /** 取一次性 SSE 票据（30 秒、只能用一次）。 */
  ticket(): Promise<string>;
  /**
   * 拼 SSE 地址。
   *
   * @param ticket 一次性票据
   * @param lastEventId 上次收到的最后一帧序号；重连时带上，服务端增量回放断线期间的帧
   */
  eventsUrl(ticket: string, lastEventId?: string): string;
  /** 当前日志级别（error/info/debug）。 */
  logLevel(): Promise<string>;
  /** 切换日志级别。 */
  setLogLevel(level: string): Promise<boolean>;
  /** 按实例 id 读采集器状态。 */
  hostInstanceCollector(hostId: string): Promise<CollectorState | null>;
  /** 按实例 id 下发采集器配置。 */
  setHostInstanceCollector(hostId: string, config: CollectorConfigInput): Promise<{ ok: boolean; error?: string }>;
  /** 按实例 id 手动启停采集器；planId 给定时只动那一份采集计划。 */
  hostInstanceCollectorCommand(hostId: string, start: boolean, planId?: string): Promise<{ ok: boolean; error?: string }>;

  /** 工作台聚合（schema v6）。 */
  overview(): Promise<OverviewRow[]>;
  /**
   * 服务端压测（schema v6）：受理一轮压测，返回的是<b>受理包络</b>，
   * 最终统计要用 {@link burstStatus} 轮询取。
   *
   * @param signal 调用方的取消信号（面板卸载/用户取消时中断这条请求）
   */
  burst(sessionId: string, request: BurstRequest, signal?: AbortSignal): Promise<BurstAccepted>;
  /** 压测进度/最近一次结果（服务端后台执行，POST 只回受理）。 */
  burstStatus(sessionId: string): Promise<BurstStatus>;
  /** v2:设备配置版本历史(config_revision 快照,新→旧)。 */
  configRevisions(name: string, limit?: number): Promise<Array<{
    revision: number; sha256: string; createdAt: number; createdBy: string; note: string;
  }>>;
  /** v2:某一历史版本的原文(版本页查看/对比草稿)。 */
  configRevision(name: string, revision: number): Promise<{ name: string; revision: number; body: string }>;
  /** v2:回滚到某一历史版本(产生新版本、不删历史;失败带回 problems)。 */
  revertConfig(name: string, revision: number, expectedModifiedMs: number | null): Promise<{
    status: number; problems: string[];
  }>;
  /** 按配置草稿算确定性预览（含事件时间线）；草稿编译失败返回 null。 */
  previewConfigDraft(text: string, fromMs: number, toMs: number, buckets: number, withEvents?: boolean): Promise<PreviewData | null>;
}

/**
 * 3.0 v2 主机独立命名空间（实现见 api/hostsV2.ts）。
 *
 * <p>单独一个接口：域模块用 {@code Pick<ApiClientHostsV2, ...>} 约束自己，
 * 少写一个方法在编译期就报出来。</p>
 */
export interface ApiClientHostsV2 {
  hostsV2(): Promise<import('./hostsV2').HostV2[]>;
  createHostV2(request: {
    name?: string;
    host: string;
    port: number;
    deviceId?: number;
    autoReconnect?: boolean;
    /** 是否立即建链；缺省 true，false 时只建实例停在断开态。 */
    connect?: boolean;
    /** 协议：hsms-ss（默认）或 secs1-tcp（SECS-I over TCP）。 */
    protocol?: string;
  }): Promise<string>;
  deleteHostV2(hostId: string): Promise<boolean>;
  saveHostV2(hostId: string, request: {
    name: string;
    host: string;
    port: number;
    deviceId: number;
    /** 协议：hsms-ss / secs1-tcp；缺省不改。 */
    protocol?: string;
  }): Promise<import('./hostsV2').HostSaveResult>;
  connectHostV2(hostId: string): Promise<void>;
  disconnectHostV2(hostId: string): Promise<void>;
  applyHostV2(hostId: string): Promise<void>;
  sendHostV2(hostId: string, sml: string): Promise<SentMessageResult>;
  hostTemplatesV2(): Promise<import('./hostsV2').HostTemplateRow[]>;
  /** 主机配置区方案库（Trace / S1F3 采集，落 config.db）。 */
  listHostPlansV2<T extends HostPlan = HostPlan>(hostId: string, kind: 'trace' | 'collect'): Promise<T[]>;
  saveHostPlanV2<T extends HostPlan>(hostId: string, kind: 'trace' | 'collect', plan: T): Promise<void>;
  deleteHostPlanV2(hostId: string, kind: 'trace' | 'collect', planId: string): Promise<void>;
  saveHostTemplateV2(request: {
    id?: string;
    name: string;
    host: string;
    port: number;
    deviceId?: number;
    note?: string;
  }): Promise<void>;
  deleteHostTemplateV2(id: string): Promise<boolean>;
}

/**
 * 参数模板库（所有设备共享的变化逻辑，实现见 api/paramTemplates.ts）。
 *
 * <p>同样单独一个接口，由域模块用 {@code Pick<...>} 约束。</p>
 */
export interface ApiClientParamTemplates {
  paramTemplates(): Promise<import('./paramTemplates').ParamTemplate[]>;
  /** 新建（id 缺省,服务端生成）/ 更新参数模板；返回落库后的 id。 */
  saveParamTemplate(request: {
    id?: string;
    name: string;
    description?: string;
    body: string;
  }): Promise<string>;
  deleteParamTemplate(id: string): Promise<boolean>;
}
