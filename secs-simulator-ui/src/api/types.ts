/**
 * 与后端 HTTP API 的契约（纯类型）。
 *
 * <p>类型故意手写而不是生成，先保持零依赖。这里只放"形状"：
 * 视图/输入类型、`ApiClient` 接口与少量常量；请求实现见 {@code api/base.ts}
 * 与 {@code api/*.ts} 的域模块。</p>
 */

/** 后端 health 里带回的身份；内部工具不做权限门槛，界面不再按它禁用任何操作。 */
export type ApiRole = 'viewer' | 'operator' | 'admin';

/** 部署期覆盖：多台设备复用一份设备配置时，逐台不同的连接标识。 */
export interface SessionOverrides {
  bindHost?: string;
  port?: number;
  deviceId?: number;
}

/** 批量新建请求。 */
export interface SessionBulkParams extends SessionOverrides {
  config: string;
  /** 1..100 */
  count: number;
  /** 第 i 台端口 = portBase + i - 1；0 表示都用配置里的端口（会冲突，仅供 demo 会话）。 */
  portBase: number;
  /** 第 i 台 device-id = deviceIdBase + i - 1。 */
  deviceIdBase: number;
}

/** 批量新建结果。 */
export interface SessionBulkResult {
  created: string[];
  failed: { index: number; error: string }[];
}

/**
 * 批量新建设备的请求：一台设备一份配置，名字 = 前缀 + 序号。
 *
 * <p>与 {@link SessionBulkParams}（一份配置开多个会话）不是同一件事：
 * 这里每台设备都有独立正文，清单里能分别编辑 / 重载 / 删除。</p>
 */
export interface DeviceBatchParams {
  /** 设备模板标识（内置或自定义）。 */
  template: string;
  /** 批次前缀：第 i 台的设备名与配置文件名都是「前缀 + 序号」。 */
  prefix: string;
  /** 起始序号（含）：第 i 台用 start + i − 1。 */
  start: number;
  /** 台数（1–100）。 */
  count: number;
  /** 起始端口：第 i 台的端口 = portBase + i − 1。 */
  portBase: number;
  /** 监听/连接地址；空串按 0.0.0.0。 */
  bindHost?: string;
  /** 被动监听。 */
  passive?: boolean;
  /** 建完是否立刻启动会话。 */
  startNow?: boolean;
}

/** 批量新建设备时真正建成的一台。 */
export interface DeviceBatchCreated {
  name: string;
  deviceName: string;
  port: number;
  deviceId: number;
  /** 会话 id；没启动或启动失败时为空串。 */
  sessionId: string;
  /** 会话启动失败的原因；成功或未启动时为空串。 */
  sessionError: string;
}

/** 批量新建设备时没建成的一台。 */
export interface DeviceBatchFailed {
  name: string;
  /** conflict / invalid / bad-name / port-in-use / failed */
  error: string;
  message: string;
}

/** 批量新建设备的结果。conflicts 非空 = 整批都没建（设备名重复）。 */
export interface DeviceBatchResult {
  created: DeviceBatchCreated[];
  failed: DeviceBatchFailed[];
  conflicts: string[];
  /**
   * 后端给的原因清单（"前缀不能带斜杠"这类）。
   *
   * <p>以前这个字段直接被前端丢掉：用户传了非法前缀，后端明明回了原因，
   * 界面只显示"一台都没建"，问题查不到。</p>
   */
  problems: string[];
}

/** 工作台批量动作名：一次请求、逐项结果。 */
export type DeviceBatchAction = 'start' | 'stop' | 'reload' | 'delete' | 'sync-config';

/** 批量动作里单项的结果。 */
export interface DeviceBatchActionItem {
  /** 请求里给的标识（会话 id / 设备 id / 配置文件名）。 */
  device: string;
  ok: boolean;
  /** 该单项的 HTTP 状态码（批量请求本身始终是 200）。 */
  status: number;
  /** 机器可读的错误码；成功时为空串。 */
  error: string;
  /** 人能读懂的原因（校验问题、保存冲突等）。 */
  message?: string;
}

/** 批量动作的汇总结果。 */
export interface DeviceBatchActionOutcome {
  action: DeviceBatchAction;
  succeeded: number;
  failed: number;
  results: DeviceBatchActionItem[];
}

/** 批量动作的附加参数（只有 sync-config 用得上）。 */
export interface DeviceBatchActionOptions {
  /** 源设备标识（sync-config 必填）。 */
  source?: string;
  /** 端口起点。 */
  portBase?: number;
  /** device-id 起点。 */
  deviceIdBase?: number;
}

export interface Counters {
  emitted?: number;
  rejected?: number;
  skipped?: number;
  wbitDropped?: number;
  traceWbitDropped?: number;
  terminalMessages?: number;
  alarmsSent?: number;
  alarmDropped?: number;
  activeAlarms?: number;
  traceFrames?: number;
  activeTraces?: number;
  hostReports?: number;
  hostLinks?: number;
  /** 设备回 S9Fx 的次数（主机发了设备不认识的报文）。 */
  s9Replies?: number;
}

export interface SessionSummary {
  id: string;
  state: string;
  controlState?: string;
  /** 是否已与主机建链（SELECTED）。 */
  hasPeer?: boolean;
  device: string;
  units: number;
  lastError: string;
  /** 装载时用的配置文件名;演示会话等无来源时为空串(配置页自动打开用)。 */
  config?: string;
  /** 正在跑的配置版本号;0 表示未知(演示会话)。与目录里的 revision 比对可知是否落后。 */
  configRevision?: number;
  counters: Counters;
}

export interface Health {
  ok: boolean;
  version: string;
  mode: string;
  sessions?: number;
  uptimeMs?: number;
  /** 后端启用访问控制时返回；开放访问时是匿名身份。 */
  user?: string;
  role?: ApiRole;
}

/** SSE 推送的报文事件（与后端 MessageEvent 对应）。 */
export interface WireMessage {
  /** 后端单调序号；历史补拉与 SSE 用它去重（旧日志行可能没有）。 */
  seq?: number;
  sessionId: string;
  /** 主机模拟实例 id；空/缺省 = 这条报文属于设备会话本身。 */
  hostId?: string;
  /** 视角：device 设备侧（默认）/ host 主机侧；两侧各记一份，按视角各读各的。 */
  perspective?: 'device' | 'host';
  direction: 'in' | 'out';
  stream: number;
  function: number;
  wbit: boolean;
  body: string;
  at: number;
}

/**
 * 一条活动报警（{@code GET /sessions/{id}/alarms} 的元素）。
 *
 * <p>只含<b>当前置位中</b>的报警：清除掉的不会出现在列表里，所以前端不用再
 * 靠 S5F1 通知重放来猜"现在有哪些报警"。{@code atMillis} 是置位时刻。</p>
 */
export interface ActiveAlarm {
  alid: number;
  text: string;
  category: number;
  atMillis: number;
}

/** 审计记录。 */
export interface AuditEntryView {
  at: number;
  actor: string;
  role: string;
  action: string;
  target: string;
  detail: string;
}

/** 事件编排计划（运行时视图）。 */
export interface EventPlanView {
  id: string;
  ceid: number;
  /** 归属单元：由所引用 CEID 的归属反查（后端计算，只读）。 */
  owner?: string;
  enabled: boolean;
  /**
   * 运行态：{@code stopped} 未启用 / {@code waiting} 已启用但发不出去 /
   * {@code running} 正在发。
   *
   * <p>和 {@code enabled} 分开：计划启动了但设备没在线（严格 GEM 下不能上报）时
   * 是 {@code waiting}，界面不能显示成"运行中"。</p>
   */
  status?: 'stopped' | 'waiting' | 'running';
  /** 未运行的原因：offline / ceid-disabled。 */
  statusReason?: string;
  /** 周期计划下一次触发时刻（会话时钟系；后端直出，0 = 未知/非周期）。 */
  nextFireAt?: number;
  /** 周期计划下一次触发的剩余毫秒（界面倒计时直接用；0 = 未知/非周期）。 */
  nextFireInMs?: number;
  triggerType: string;
  atMs?: number;
  periodMs?: number;
  jitterMs?: number;
  expression?: string;
  debounceMs?: number;
  sourcePlan?: string;
  delayMs?: number;
}

/**
 * 工艺周期运行态（2026-11-16 设计 §2.4：GET /api/v2/devices/{id}/cycle）。
 */
export interface CycleRuntimeView {
  state: 'STOPPED' | 'RUNNING' | 'FINISHED';
  /** 启动锚点（会话时钟系）；未启动过为 0。 */
  startedAt: number;
  /** 当前片号（从 0 开始）。 */
  waferIndex: number;
  /** 片内相位（毫秒）。 */
  phaseMs: number;
  /** 总片数（配置 cycle.count；无 cycle 段为 0）。 */
  totalWafers: number;
  /** 已发片内事件数。 */
  firedCount: number;
  /** 配置里是否有 cycle 段。 */
  hasCycle: boolean;
}

/** 手动发送 SML 的结果。 */
export interface SentMessageResult {
  ok: boolean;
  stream: number;
  function: number;
  wbit: boolean;
  /** 规范化后的发送内容（与请求原文可能只差空白）。 */
  sentSml: string;
  /** W 位发出但主机未在 T3 内回复。 */
  timedOut: boolean;
  replyStream?: number;
  replyFunction?: number;
  replyWbit?: boolean;
  replySml?: string | null;
  elapsedMs: number;
}

/** 报文历史：最多 limit 条，total 是过滤后的总数。 */
export interface MessagePage {
  messages: WireMessage[];
  total: number;
  limit: number;
  truncated: boolean;
  /** 数据来源：memory = 内存环（缺省），file = 磁盘对象日志回读。 */
  source?: 'memory' | 'file';
  /** 磁盘回读时是否还有更早的记录可翻。 */
  hasMore?: boolean;
  /** 磁盘回读的下一页游标（本页最旧一条的 at / seq）。 */
  nextBefore?: number;
  nextSeq?: number;
}

/**
 * 报文历史的服务端过滤项。
 *
 * <p>{@code before}/{@code beforeSeq} 是翻旧账的游标（同毫秒内靠 seq 再切一刀），
 * {@code stream}/{@code function} 过滤报文类型；{@code host}/{@code perspective}
 * 按主机对象与视角筛选；{@code history=true} 改为回读磁盘上的对象日志。</p>
 */
export interface MessageHistoryOptions {
  before?: number;
  beforeSeq?: number;
  stream?: number;
  function?: number;
  host?: string;
  perspective?: 'device' | 'host';
  history?: boolean;
}

/** 报文监控按对象回读磁盘历史时的分页条件（由监控抽屉构造、App 负责发请求）。 */
export interface MessageHistoryPageQuery {
  before?: number;
  beforeSeq?: number;
  /** 已按对象视角换算好的方向（in = 该对象收到）。 */
  direction?: 'in' | 'out';
  stream?: number;
  function?: number;
  limit?: number;
}

/** 审计的服务端过滤项:action/actor 精确匹配,空串/undefined 表示全部;before 是翻旧账的游标。 */
export interface AuditFilters {
  action?: string;
  actor?: string;
  before?: number;
}

/** 曲线预览：分桶 min/max/avg。 */
export interface PreviewSeries {
  svid: number;
  owner?: string;
  unit?: string;
  min: number[];
  max: number[];
  avg: number[];
}

/** 预览窗口内的一条事件标记（schema v6:运行时=编排重放,草稿=模拟时间轴）。 */
export interface PreviewEventMark {
  at: number;
  ceid: number;
  planId?: string;
}

export interface PreviewData {
  from: number;
  to: number;
  buckets: number;
  bucketMs: number;
  /** 返回的序列；后端预览上限 32 条。 */
  series: PreviewSeries[];
  /** 会话里的 SVID 总数；老后端可能没有。 */
  svidTotal?: number;
  /** 是否只返回了前 32 条。 */
  truncated?: boolean;
  /** 窗口内的事件标记；老后端没有该字段。 */
  events?: PreviewEventMark[];
  /** 工艺周期片内事件标记（与 events 分袋：周期预览/事件计划预览各取一袋）。 */
  cycleEvents?: PreviewEventMark[];
}

/** 工作台聚合里的一台设备（schema v6 overview 端点）。 */
export interface OverviewRow {
  id: string;
  state: string;
  controlState: string;
  hasPeer: boolean;
  device: string;
  units: number;
  port: number;
  counters: Record<string, number>;
  msgsPerMin: number;
  s6f11PerMin: number;
  lastEventAt: number;
  uptimeMs: number;
  hostSim?: boolean;
}

/** 服务端压测请求（schema v6 burst 端点）。 */
export interface BurstRequest {
  kind: 'message' | 'ceid' | 'alarm';
  count: number;
  intervalMs?: number;
  sml?: string;
  ceid?: number;
  alid?: number;
  text?: string;
  category?: number;
}

export interface BurstResult {
  sent: number;
  failed: number;
  durationMs: number;
  latencyP50: number;
  latencyP95: number;
  latencyMax: number;
}

/**
 * 压测受理响应（POST /sessions/{id}/burst，HTTP 202）。
 *
 * <p>压测在服务端后台执行，POST 只回"收到了"，统计字段这时全是 0；
 * 真正的结果要靠 {@link BurstStatus} 轮询取。以前这里写的是
 * {@link BurstResult}，与实际返回的包络对不上，调用方一读就是 undefined。</p>
 */
export interface BurstAccepted {
  ok: boolean;
  /** 后端是否受理（受理才是 202）。 */
  accepted: boolean;
  /** 是否正在跑（受理时恒为 true）。 */
  running: boolean;
  /** 本轮计划发送的条数。 */
  count: number;
  sent: number;
  failed: number;
  skipped?: number;
  aborted?: boolean;
  durationMs: number;
  latencyP50: number;
  latencyP95: number;
  latencyMax: number;
}

/**
 * 压测进度/最近一次结果（GET /sessions/{id}/burst）。
 *
 * <p>压测在服务端后台执行，POST 只回 202 受理；这里带 `running` 供界面轮询。</p>
 */
export interface BurstStatus extends Partial<BurstResult> {
  ok: boolean;
  accepted?: boolean;
  running: boolean;
  aborted?: boolean;
  skipped?: number;
  error?: string;
}

/** 主机模拟 S1F3 采集器的配置（一份配置 = 一个采集计划）。 */
export interface CollectorConfigInput {
  /** 采集计划 id（方案库里的 id）：一台主机可以挂多份采集器，按它区分。 */
  planId?: string;
  startCeid: number;
  stopCeid: number;
  intervalMs: number;
  svids: { id: number; name?: string; unit?: string }[];
}

/** 一份采集计划（= 这台主机上的一份采集器）的状态与数据。 */
export interface CollectorPlanState {
  planId: string;
  configured: boolean;
  running: boolean;
  armed?: boolean;
  mode?: 'local' | 'remote';
  startCeid?: number;
  stopCeid?: number;
  intervalMs?: number;
  svids?: { id: number; name?: string; unit?: string }[];
  samples?: number;
  decodeErrors?: number;
  lastRttMs?: number;
  staleSvids?: number[];
  series?: { svid: number; name?: string; unit?: string; t: number[]; v: number[] }[];
}

/**
 * 主机 S1F3 采集器的总体状态。
 *
 * <p>一台主机可以同时挂多份采集器（按采集计划分开），各自独立启停；
 * 顶层 configured/running/armed 是「任意一份」的汇总，明细在 collectors 里。</p>
 */
export interface CollectorState {
  configured: boolean;
  running: boolean;
  armed?: boolean;
  collectors?: CollectorPlanState[];
}

/** 目录里的一个 CEID（绝对 ID + 语义）。 */
export interface CatalogCeid {
  ceid: number;
  owner: string;
  slot: string;
  reports: number[];
  /** 有效定义来自主机（S2F35）还是本地配置。 */
  source?: 'local' | 'host';
  /** 是否被 S2F37 禁用。禁用的事件直接丢弃、不缓存。 */
  enabled?: boolean;
}

/** 目录里的一个报告定义。 */
export interface CatalogReport {
  rptid: number;
  owner: string;
  slot: string;
  svids: number[];
  /** 有效 VID 列表来自主机（S2F33）还是本地配置。 */
  source?: 'local' | 'host';
}

/** 目录里的一个 SVID。 */
export interface CatalogSvid {
  svid: number;
  owner: string;
  slot: string;
  type: string;
  unit: string;
  /** 是否被「设定」钉住(设备页·状态变量);后端目录视图带回,刷新不丢。 */
  pinned?: boolean;
}

/**
 * 设备目录：把"绝对 ID → 语义"的映射摊开。
 *
 * 每个单元有独立的 CEID 号段，所以目录必须按会话取，不能跨设备复用。
 * 报告与事件的来源已按主机覆盖层算好（ADR-0006），看到的就是实际发出去的那份。
 */
export interface Catalog {
  ceids: CatalogCeid[];
  reports: CatalogReport[];
  svids: CatalogSvid[];
  /** 主机定义的报告数 / 链接数。 */
  hostReports?: number;
  hostLinks?: number;
  /** 主机是否把全部事件上报关掉了（S2F37）。 */
  hostAllDisabled?: boolean;
}

export const EMPTY_CATALOG: Catalog = { ceids: [], reports: [], svids: [] };

/** 运行时可编辑的目录种类（v2 设备运行时端点）。 */
export type RuntimeCatalogKind = 'ceid' | 'report' | 'svid';

/** 运行时新增/改写 CEID 的正文。 */
export interface RuntimeCeidPayload {
  id: number;
  slot: string;
  owner?: string;
  reports: number[];
}

/** 运行时新增/改写报告（RPTID）的正文。 */
export interface RuntimeReportPayload {
  id: number;
  slot: string;
  owner?: string;
  svids: number[];
}

/** 运行时新增/改写状态变量（SVID）的正文。 */
export interface RuntimeSvidPayload {
  id: number;
  slot: string;
  owner?: string;
  type: string;
  unit?: string;
}

export type RuntimeCatalogPayload =
  | RuntimeCeidPayload
  | RuntimeReportPayload
  | RuntimeSvidPayload;

/**
 * 设备/主机的区域分组（{@code GET/PUT /api/v1/ui/regions}）。
 *
 * <p>与设备配置分开存：分组只是"界面怎么组织设备"，不改变设备本身。
 * 落 config.db 后换机器打开界面也能看到同一份分组。</p>
 */
export interface UiRegions {
  /** 分组名目录；Default 恒在第一位。 */
  names: string[];
  /** 配置文件名 → 分组。 */
  devices: Record<string, string>;
  /** 主机实例 id → 分组。 */
  hosts: Record<string, string>;
}

/** 配置目录里的一个配置文件。 */
export interface ConfigEntry {
  name: string;
  sizeBytes: number;
  modifiedMs: number;
  /** 配置里的监听端口(后端解析后随列表返回);0 表示未知/配置不合法。 */
  port?: number;
  /** 当前配置版本号;与 SessionSummary.configRevision 比对可知会话是否落后。 */
  revision?: number;
  /** 新建时记录的模板 id；旧配置没有。 */
  template?: string;
}

/** 内置设备模板目录里的一项。 */
export interface ConfigTemplateEntry {
  id: string;
  label: string;
  description: string;
  /** builtin / custom */
  source?: string;
  sizeBytes?: number;
  modifiedMs?: number;
}

/** 一份配置的原文快照:modifiedMs 用于保存时的 If-Match 并发保护。 */
export interface ConfigTextSnapshot {
  text: string;
  modifiedMs: number | null;
}

/** 校验结果：valid 为假时 problems 里是具体哪里错了。 */
export interface ConfigProblems {
  valid: boolean;
  problems: string[];
}

/** 保存结果：状态码 + 问题清单（422 时非空）。 */
export interface ConfigSaveResult {
  status: number;
  problems: string[];
}

/**
 * 配置段名：与后端 ConfigSection 白名单一一对应。
 *
 * <p>页面只提交自己拥有的段，后端按段替换、按段生效——改「工艺周期」
 * 不会把「事件计划」页没保存的半成品一起写进文件。</p>
 */
export type ConfigSectionName =
  | 'session'
  | 'structure'
  | 'svids'
  | 'reports'
  | 'ceids'
  | 'constants'
  | 'context'
  | 'cycle'
  | 'plans'
  | 'throttle';

/** 段的影响级别：断链重建 / 不断链但重置 / 全部保留。 */
export type ConfigSectionEffect = 'reconnect' | 'hot-reset' | 'hot';

/** 分段保存结果。 */
export interface ConfigSectionSaveResult {
  status: number;
  problems: string[];
  /** 实际变化的段（后端按内容判定，不信前端报的） */
  changed: ConfigSectionName[];
  effect: ConfigSectionEffect;
  /** 失败时的错误码：revision-conflict / not-offline / cycle-running-guard / ecv-overwrite / config-invalid */
  error: string;
  /** 给人看的说明（守卫拒绝的原因、哪些变量被周期引用） */
  detail: string;
}

/** 分段生效结果：哪些运行态被重置、哪些被保留。 */
export interface ConfigSectionApplyResult {
  status: number;
  effect: ConfigSectionEffect;
  changed: ConfigSectionName[];
  /** model / values / schedule / cycle / trace / edits / plans / pins 等 */
  reset: string[];
  preserved: string[];
  /** 换表时保留下来的启用计划数 */
  plansKept: number;
  /** 因 SVID 被删而失效的钉值数 */
  pinsDropped: number;
  error: string;
  detail: string;
}

/**
 * 一条已保存的 Trace 采集计划（对应一条 S2F23）。
 *
 * <p>定义放在 api 层：主机方案库既走 HTTP 接口也要在界面里编辑，
 * 两边共用一份类型，免得接口这边只能写 {@code Record<string, unknown>}。</p>
 */
export interface TracePlan {
  id: string;
  name: string;
  trid: number;
  dsper: number;
  totsmp: number;
  repgsz: number;
  /** 逗号/空格分隔的 SVID 文本，保持用户原始填写形态。 */
  svids: string;
  createdAt: number;
}

/** 一条已保存的 S1F3 采集配置。 */
export interface CollectPlan {
  id: string;
  name: string;
  startCeid: string;
  stopCeid: string;
  intervalMs: string;
  svids: string;
  createdAt: number;
}

/** 主机方案库里的方案（Trace 或 S1F3 采集）。 */
export type HostPlan = TracePlan | CollectPlan;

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
