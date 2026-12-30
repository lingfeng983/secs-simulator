import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type ApiClient,
  type AuditEntryView,
  type BurstRequest,
  type BurstResult,
  type Catalog,
  type CollectorConfigInput,
  type CollectorState,
  type ConfigEntry,
  type ConfigProblems,
  type ConfigSaveResult,
  type ConfigSectionApplyResult,
  type ConfigSectionName,
  type ConfigSectionSaveResult,
  type ConfigTemplateEntry,
  type ConfigTextSnapshot,
  type EventPlanView,
  type Health,
  type DeviceBatchParams,
  type DeviceBatchResult,
  type OverviewRow,
  type PreviewData,
  type SentMessageResult,
  type SessionBulkParams,
  type SessionBulkResult,
  type SessionSummary,
} from '../api';
import type { Notifier } from './useToasts';
import { createRequestSeq } from './requestSeq';
import { useSessionCommands } from './useSessionCommands';
import { useConfigCommands } from './useConfigCommands';
import { useAuditFeed } from './useAuditFeed';
import { useDeviceEdits } from './useDeviceEdits';
import { useDeviceOps } from './useDeviceOps';
import { useServerOps, type BurstProgress } from './useServerOps';
import { useLogLevel } from './useLogLevel';

/** 各类资源的轮询间隔（毫秒）。 */
const INTERVAL = {
  /**
   * 健康与会话：由事件流驱动（session / device-link / alarm / config-changed
   * 通知会立刻刷新），这里的轮询只是兜底——事件流断开或漏帧时，界面最多旧这么多。
   */
  session: 10_000,
  /**
   * 明细（目录/事件计划）：没有对应的 SSE 通知，只能靠轮询；
   * 设备页盯得紧一些，其余页面降频。
   */
  sessionDetail: 3_000,
  /**
   * 不在设备页时的明细节奏。
   *
   * <p>目录（catalog）与事件计划只有设备页在读，但命令面板的「查看 SVID」
   * 也从目录里取条目——完全停掉会让用户在工作台按 Ctrl+K 找不到 SVID。
   * 所以不是停，而是降到 30 秒：数据还新鲜，后端少干 9 成的活。</p>
   */
  sessionDetailIdle: 30_000,
  /** 审计：非审计页只兜底（SSE / 手动刷新为主），审计页保持 5s。 */
  audit: 60_000,
  auditHot: 5_000,
  /** 工作台聚合：低频兜底，非当前页不催；与配置目录/审计各自独立可调。 */
  overview: 10_000,
  /** 配置目录：低频。 */
  config: 15_000,
} as const;

/** 明细轮询的间隔：设备页盯得紧，其它页面降到 20 秒。 */
function detailIntervalOf(hot: boolean): number {
  return hot ? INTERVAL.sessionDetail : INTERVAL.sessionDetailIdle;
}

function auditIntervalOf(hot: boolean): number {
  return hot ? INTERVAL.auditHot : INTERVAL.audit;
}

/** useBackend 的可选行为开关。 */
export interface BackendOptions {
  /**
   * 当前路由是不是"要看会话明细"的设备页。
   *
   * <p>明细轮询按页面需要：设备页 2 秒一拉，其余页面降到
   * {@link INTERVAL.sessionDetailIdle}。缺省 true（保持旧行为，测试与
   * 单页用法都不受影响）。</p>
   */
  sessionDetailHot?: boolean;
  /** 当前是不是审计页：审计页 5s 兜底，其它页降到 60s（不拉空闲审计列表）。 */
  auditHot?: boolean;
}

/**
 * 控制器返回的东西。
 *
 * <p>把"页面长什么样"和"后端现在什么状态"分开：
 * 面板只管渲染和收集输入，所有轮询与写操作都在这里统一处理。</p>
 */
export interface BackendController {
  health: Health | null;
  /** API 客户端:主机模拟页直接用它建多主机实例。 */
  client: ApiClient | null;

  sessions: SessionSummary[];
  /**
   * 会话清单的首轮请求是否已经回来（成功或失败都算）。
   *
   * <p>只在首轮为 false，之后恒为 true——清单类 UI 靠它区分"还在读"与"真的没有"。
   * 轮询刷新期间它保持 true，所以不会让表格反复闪骨架。</p>
   */
  sessionsReady: boolean;
  /** 当前选中的会话；所有面板共用它。 */
  activeSession: string;
  setActiveSession: (id: string) => void;

  catalog: Catalog | null;
  eventPlans: EventPlanView[];
  auditEntries: AuditEntryView[];
  /** 「载入更早」翻出来的更旧审计页(轮询不刷新它,随过滤变化清空)。 */
  auditOlder: AuditEntryView[];
  /** 审计服务端过滤(action/actor 精确匹配,空串=全部);轮询也带着它取数。 */
  auditFilter: { action: string; actor: string };
  /** 设置审计过滤并立刻按新过滤取一次。 */
  setAuditFilter: (filter: { action?: string; actor?: string }) => Promise<void>;
  /** 审计「载入更早」:以当前视图最早一条为游标向更早翻一页。 */
  loadAuditOlder: () => Promise<void>;
  /** 最近一次审计拉取失败的原因；空串 = 正常。失败时保留上一份数据。 */
  auditError: string;
  /** 审计首轮是否已返回（只在首轮为 false）；审计表靠它区分"还在读"与"真的没有记录"。 */
  auditLoaded: boolean;
  configList: ConfigEntry[];

  /** 正在刷新（用于按钮上的等待态）。 */
  refreshing: boolean;

  refreshAll: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshConfigs: () => Promise<void>;

  /** 新建会话；返回 HTTP 状态码（201 = 建成，0 = 未连后端或请求异常）。 */
  createSession: (config: string) => Promise<number>;
  /** 从一份设备配置批量开多台设备；返回逐台结果。 */
  bulkCreateSessions: (params: SessionBulkParams) => Promise<SessionBulkResult | null>;
  /** 对多台设备并发触发上报；onProgress 报告进度。 */
  batchTrigger: (
    ids: ReadonlySet<string>,
    ceid: number,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<{ ok: number; fail: number }>;
  /** 对多台设备并发重载。 */
  batchReload: (
    ids: ReadonlySet<string>,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<{ ok: number; fail: number }>;
  /** 对多台设备并发关闭。 */
  batchClose: (
    ids: ReadonlySet<string>,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<{ ok: number; fail: number }>;
  /** 当前后端日志级别。 */
  logLevel: string;
  /** 后端不可达的错误文案；空串 = 正常。 */
  backendError: string;
  /** 会话清单读取失败的原因；空串 = 正常。与 backendError 分开：两者能同时出问题。 */
  sessionsError: string;
  /** 配置目录读取失败的原因；空串 = 正常。 */
  configError: string;
  /** 切换后端日志级别；返回是否成功。 */
  setLogLevel: (level: string) => Promise<boolean>;
  /** 新建一份配置；templateId 缺省是空骨架。返回 HTTP 状态码。 */
  createConfig: (name: string, templateId?: string) => Promise<number>;
  /**
   * 批量新建设备：一台一份配置，名字 = 前缀 + 序号，Device ID 恒为 0。
   *
   * <p>设备名重复时整批拒绝（`conflicts` 非空、`created` 为空），
   * 不会留下半批设备。</p>
   */
  createDevicesBatch: (params: DeviceBatchParams) => Promise<DeviceBatchResult | null>;
  /** 删掉一台设备（软删，后端先停会话）。返回 HTTP 状态码：200 删掉了，404 本来就没有。 */
  deleteConfig: (name: string) => Promise<number>;
  /** 内置设备模板目录（新建配置的选型列表）。 */
  configTemplates: () => Promise<ConfigTemplateEntry[]>;
  /** 读配置原文(带 modifiedMs 快照);读不到返回 null。 */
  readConfig: (name: string) => Promise<ConfigTextSnapshot | null>;
  /** 只校验不落盘。 */
  validateConfig: (name: string, text: string) => Promise<ConfigProblems | null>;
  /** 校验通过后落盘;expectedModifiedMs 非空时 If-Match 并发保护,被改过回 409。 */
  saveConfig: (name: string, text: string, expectedModifiedMs?: number | null) => Promise<ConfigSaveResult | null>;
  /** 按段保存：只提交本页拥有的片段，回实际变化的段与影响级别。 */
  saveConfigSections: (
    name: string,
    sections: Partial<Record<ConfigSectionName, unknown>>,
    expectedModifiedMs?: number | null,
    confirmOverwrite?: boolean,
  ) => Promise<ConfigSectionSaveResult | null>;
  /** 把刚保存的段应用到正在跑的这台设备（按段最小生效）。 */
  applyConfigSections: (
    deviceId: string,
    sections: readonly ConfigSectionName[],
  ) => Promise<ConfigSectionApplyResult | null>;
  closeSession: (sessionId: string) => Promise<void>;
  /** 重新建链：断开态的设备对象复用，模型/钉值/计划启用态原样恢复。 */
  connectSession: (deviceId: string) => Promise<void>;
  /** 手动上线 / 下线（GEM 里等价于主机发 S1F17 / S1F15）；未建链时提示先启动。 */
  setDeviceOnline: (deviceId: string, online: boolean) => Promise<void>;
  reloadSession: (sessionId: string) => Promise<void>;
  trigger: (sessionId: string, ceid: number) => Promise<void>;
  setAlarm: (sessionId: string, alid: number, set: boolean, text: string, category: number) => Promise<void>;
  toggleEvent: (plan: EventPlanView) => Promise<void>;
  /* 定义类编辑已上收配置区（写配置草稿）；运行时目录编辑端点不再从前端调用。 */
  /** 只回放某一条编排计划的预览（事件及其效果）。 */
  previewPlan: (sessionId: string, planId: string, windowMs: number) => Promise<PreviewData | null>;
  /** 整台设备的运行态预览（全部 SVID + 全部事件标记）：运行区预览卡用。 */
  previewSession: (sessionId: string, windowMs: number) => Promise<PreviewData | null>;
  /** 拉整台设备的曲线(全部 SVID + 事件标记),用于"事件串起来"的预览。 */
  /** 手动发送一条 SML；返回发送结果。 */
  sendSml: (sessionId: string, sml: string) => Promise<SentMessageResult | null>;

  /** 工作台聚合(v6):每台设备的速率/计数一览。 */
  overview: OverviewRow[];
  refreshOverview: () => Promise<void>;
  /** 服务端压测(v6)；onProgress 每轮轮询报一次进度（已发 / 失败 / 计划条数）。 */
  burst: (
    sessionId: string,
    request: BurstRequest,
    signal?: AbortSignal,
    onProgress?: (progress: BurstProgress) => void,
  ) => Promise<BurstResult>;
}

/**
 * 后端控制器。
 *
 * <p>这里只剩"装配"：轮询调度、当前会话选择，以及把各域 hook 拼成
 * {@link BackendController}。具体操作按域拆在 state/ 下的 useXxx hook 里
 * （会话、配置、审计、运行时编辑、设备操作、服务端任务、日志级别），
 * 本文件不再承载业务细节。</p>
 *
 * <p>轮询收成<b>一个</b>调度器：每个资源按自己的节奏到点才刷新，
 * 页面切到后台就整体暂停，回到前台立刻补一次。原来五个定时器各打各的请求，
 * 互相错开还容易撞在一起，界面上看着"一顿一顿的"。</p>
 */
export function useBackend(
  client: ApiClient | null,
  notifier: Notifier,
  options?: BackendOptions,
): BackendController {
  /* 明细轮询的热度：设备页才需要 2 秒级的目录/事件刷新 */
  const sessionDetailHot = options?.sessionDetailHot ?? true;
  const auditHot = options?.auditHot ?? false;

  const [health, setHealth] = useState<Health | null>(null);
  /** 后端不可达时的最后错误；空串 = 正常。全局横幅靠它。 */
  const [backendError, setBackendError] = useState('');
  /** 会话清单读不到时的原因；空串 = 正常。与 backendError 分开报。 */
  const [sessionsError, setSessionsError] = useState('');
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  /** 会话清单首轮是否已返回；只在首轮为 false，之后恒为 true。 */
  const [sessionsReady, setSessionsReady] = useState(false);
  const [activeSession, setActiveSession] = useState('');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [eventPlans, setEventPlans] = useState<EventPlanView[]>([]);
  const [configList, setConfigList] = useState<ConfigEntry[]>([]);
  /** 配置目录读取失败的原因；空串 = 正常。侧栏与新建下拉为空时用它解释"为什么没有配置"。 */
  const [configError, setConfigError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  /** 当前活跃会话的同步镜像：异步响应回来时判断"是不是已经切走了"。 */
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;

  /** 明细轮询的热度也要一份镜像：调度器不能因为它变了就整体重跑。 */
  const sessionDetailHotRef = useRef(sessionDetailHot);
  sessionDetailHotRef.current = sessionDetailHot;
  const auditHotRef = useRef(auditHot);
  auditHotRef.current = auditHot;

  /* 轮询序号：请求可能叠 4 期（8s 超时 × 2s 节奏），过期响应既不能覆盖
     新快照，也不能把旧的失败写回 backendError（新一次已成功）。 */
  const sessionsSeqRef = useRef(createRequestSeq());

  /* 每个资源"上一次请求还在不在路上"：8 秒超时配 2 秒节奏，
     不看着就是同一个资源叠三四条请求。 */
  const inFlightRef = useRef<Record<string, boolean>>({});

  /** 跑一个资源的刷新；上一次还没回来就跳过这一轮（不重复发请求）。 */
  const runResource = useCallback(async (key: string, task: () => Promise<void>) => {
    if (inFlightRef.current[key]) {
      return;
    }
    inFlightRef.current[key] = true;
    try {
      await task();
    } finally {
      inFlightRef.current[key] = false;
    }
  }, []);

  /** 调度器的 tick：换设备时直接调它，让新会话的明细立刻刷出来。 */
  const tickRef = useRef<() => void>(() => undefined);

  /* ---------- 读取 ---------- */

  const refreshSessions = useCallback(async () => {
    if (client === null) {
      return;
    }
    const token = sessionsSeqRef.current.begin();
    const [healthResult, sessionsResult] = await Promise.allSettled([client.health(), client.sessions()]);
    if (!sessionsSeqRef.current.isCurrent(token)) {
      return;
    }
    if (healthResult.status === 'fulfilled') {
      setHealth(healthResult.value);
      setBackendError('');
    } else {
      setBackendError((healthResult.reason as Error)?.message ?? '后端不可达');
    }
    if (sessionsResult.status === 'fulfilled') {
      setSessions(sessionsResult.value);
      setSessionsError('');
    } else {
      /* 会话清单读不到要单独说一声：以前这里是空的，只有 health 失败才有横幅。
         于是"后端活着、但 /sessions 挂了"这件事界面上完全看不见，
         清单空着也说不清是谁的问题。 */
      setSessionsError((sessionsResult.reason as Error)?.message ?? '读取会话列表失败');
    }
    /* 首轮已返回（成功或失败都算）：此后清单类 UI 不再显示骨架。
       失败时表格走 error 分支，而不是"暂无数据 + 0 条"。 */
    setSessionsReady(true);
  }, [client]);

  const refreshConfigs = useCallback(async () => {
    if (client === null) {
      return;
    }
    try {
      setConfigList(await client.configs());
      setConfigError('');
    } catch (cause) {
      /* 以前是空 catch：首次失败时侧栏"没有设备"、新建下拉为空，health 却正常，
         用户完全看不到原因。记下来，界面上至少有一句可读的解释。 */
      setConfigError((cause as Error).message || '读取配置目录失败');
    }
  }, [client]);

  /* 报警 / 终端消息 / 主机模拟开关的本地快照已删除：
     它们没有独立触发点（状态由异步 ACK 决定），主机模拟也已迁到独立页，
     原来每 2 秒拉一次纯属白跑。报警是否真的到达主机去「消息」页看 S5F1/S5F2。 */

  /** 拉某个会话的目录 / 事件计划。 */
  const refreshSessionDetail = useCallback(
    async (sessionId: string) => {
      if (client === null || sessionId === '') {
        return;
      }
      const [catalogResult, eventsResult] = await Promise.allSettled([
        client.catalog(sessionId),
        client.events(sessionId),
      ]);
      /* 响应回来时可能已经切到别的设备：过期结果不能写进当前面板，
         否则"结构/事件"页会短暂挂着上一台设备的数据 */
      if (activeSessionRef.current !== sessionId) {
        return;
      }
      if (catalogResult.status === 'fulfilled') {
        setCatalog(catalogResult.value);
      }
      if (eventsResult.status === 'fulfilled') {
        setEventPlans(eventsResult.value);
      }
    },
    [client],
  );

  /* ---------- 各域 hook ---------- */

  const audit = useAuditFeed(client, notifier);
  const edits = useDeviceEdits({ client, notifier });
  const ops = useDeviceOps({ client, notifier, activeSession, refreshSessionDetail });
  const serverOps = useServerOps(client);
  const logLevel = useLogLevel(client, notifier);

  const refreshAll = useCallback(async () => {
    if (client === null) {
      return;
    }
    setRefreshing(true);
    try {
      await Promise.all([
        refreshSessions(),
        refreshSessionDetail(activeSession),
        audit.refresh(),
        refreshConfigs(),
        logLevel.refresh(),
        serverOps.refreshOverview(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [client, activeSession, refreshSessions, refreshSessionDetail, audit.refresh, refreshConfigs, logLevel.refresh, serverOps.refreshOverview]);

  /* 单一调度器：按各自节奏到点刷新。
     依赖里只有 client 与各刷新回调：当前会话与明细热度都放在 ref 里读。
     以前这两个值在依赖数组里，一变就把所有 due 清零并立刻重发一遍
     （会话 + 明细 + 审计 + 配置 + 总览 ≈ 8 条请求）——切一次设备、
     切一次页面就来一轮。 */
  useEffect(() => {
    if (client === null) {
      setHealth(null);
      setSessions([]);
      setCatalog(null);
      setEventPlans([]);
      setConfigList([]);
      return;
    }

    const due: Record<string, number> = {
      session: 0,
      detail: 0,
      audit: 0,
      config: 0,
      overview: 0,
    };
    /* 上一次拉明细时用的是哪个会话：变了就立刻补一次，不等下一个节奏点。 */
    let detailSession = activeSessionRef.current;
    let detailInterval = detailIntervalOf(sessionDetailHotRef.current);

    const tick = async () => {
      /* 页面在后台时不刷：看不见的界面不值得让后端干活 */
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      const now = Date.now();

      /* 明细节奏变了（设备页 ⇄ 其它页）：重算下一次到期时间。
         变热立刻刷一次，变冷就按新节奏等。 */
      const nextInterval = detailIntervalOf(sessionDetailHotRef.current);
      if (nextInterval !== detailInterval) {
        detailInterval = nextInterval;
        due.detail = sessionDetailHotRef.current ? now : now + nextInterval;
      }
      if (auditHotRef.current) {
        due.audit = Math.min(due.audit, now + INTERVAL.auditHot);
      }

      /* 换设备了：立刻拉新设备的目录/事件计划，不等下一个节奏点 */
      const session = activeSessionRef.current;
      if (session !== detailSession) {
        detailSession = session;
        due.detail = 0;
      }

      /* 上一次还没回来就跳过这一轮：不叠请求，也不推进到期时间
         （请求一回来，下一次 tick 就补上） */
      if (now >= due.session && !inFlightRef.current.session) {
        due.session = now + INTERVAL.session;
        void runResource('session', refreshSessions);
      }
      if (now >= due.detail && !inFlightRef.current.detail) {
        due.detail = now + detailInterval;
        void runResource('detail', () => refreshSessionDetail(activeSessionRef.current));
      }
      const nextAuditInterval = auditIntervalOf(auditHotRef.current);
      if (now >= due.audit && !inFlightRef.current.audit) {
        due.audit = now + nextAuditInterval;
        void runResource('audit', audit.refresh);
      }
      if (now >= due.config && !inFlightRef.current.config) {
        due.config = now + INTERVAL.config;
        void runResource('config', refreshConfigs);
      }
      if (now >= due.overview && !inFlightRef.current.overview) {
        due.overview = now + INTERVAL.overview;
        void runResource('overview', serverOps.refreshOverview);
      }
    };

    tickRef.current = () => {
      void tick();
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1000);

    /* 回到前台立刻补一次，不然界面会停留在旧数据上好几秒 */
    const onVisible = () => {
      if (!document.hidden) {
        due.session = 0;
        due.detail = 0;
        void tick();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      tickRef.current = () => undefined;
    };
  }, [client, refreshSessions, refreshSessionDetail, audit.refresh, refreshConfigs, serverOps.refreshOverview]);

  /* 换设备：立刻刷一次新设备的明细。
     调度器不再因为换设备而整体重跑，这一步得单独做；tick 里只带明细到期，
     其它资源（会话/审计/配置/总览）不会跟着重来一遍。 */
  useEffect(() => {
    if (client === null) {
      return;
    }
    tickRef.current();
  }, [client, activeSession]);

  /* 选中的会话必须真实存在 */
  useEffect(() => {
    if (sessions.length === 0) {
      if (activeSession !== '') {
        setActiveSession('');
      }
      return;
    }
    if (!sessions.some((session) => session.id === activeSession)) {
      setActiveSession(sessions[0].id);
    }
  }, [sessions, activeSession]);

  /* 切会话先把明细清掉：不清的话，在新会话的目录回来之前，页面上挂着的
     是上一台设备的 CEID/报告/SVID 与计划列表——标题已经换了、数据没换。
     而且新会话的拉取一旦失败（或一直没回来），这份旧数据会**永久**留着。
     用 layout effect 是为了赶在浏览器绘制之前清掉，不让用户看到错帧。
     这里不能只判 `activeSession === ''`：断开/删除设备时 activeSession 未必
     先变空，两个非空会话之间直接切换才是最常走的那条路。 */
  useLayoutEffect(() => {
    setCatalog(null);
    setEventPlans([]);
  }, [activeSession]);

  const sessionCommands = useSessionCommands({ client, notifier, refreshSessions, refreshSessionDetail });

  /**
   * 保存配置后让相关会话生效：对每个运行中会话调一次重载。
   *
   * <p>按 sessions 里的 config 字段精确匹配"哪些会话用这份文件"；只有老版本
   * JSON 整体缺该字段时才退回全部重载。重载对每个会话都按<b>它自己的来源</b>
   * 重读——用的是同一份磁盘目录，保存过的改动自然被带上；演示会话回
   * not-reloadable，被安静跳过。连接标识没变的会话走热生效不断连，变化了才重建。</p>
   */
  const notifierRef = useRef(notifier);
  notifierRef.current = notifier;
  const reloadSessionsUsing = useCallback(
    async (configName: string) => {
      if (client === null) {
        return;
      }
      /* 只重载用这份配置的会话。"没匹配到"要分两种情况：
         ① 老版本 sessions JSON 整体没有 config 字段——无法精确匹配，
            退回"全部重载"以保持旧行为；
         ② 字段存在但确实没人用这份配置（新建/未启动设备的配置）——
            谁都不需要重载，不能把全部运行中设备拖着重启一遍。 */
      const matched = configName === ''
        ? []
        : sessions.filter((session) => session.config === configName);
      const hasConfigField = sessions.some((session) => session.config !== undefined);
      const targets = matched.length > 0 ? matched : (hasConfigField ? [] : sessions);

      let hot = 0;
      let failed = 0;
      for (const session of targets) {
        try {
          const status = await client.reloadSession(session.id);
          if (status === 200) {
            hot += 1;
          } else {
            failed += 1;
          }
        } catch {
          /* 单个会话重载失败不阻断其余，但要计数——全部失败还报"已生效"，
             用户会以为改动上线了，实际设备还在跑旧配置 */
          failed += 1;
        }
      }
      if (failed > 0) {
        notifierRef.current.warn(
          `配置已保存，但 ${failed} 个会话未能生效`,
          `${hot} 个已重启（连接标识未变的走热生效）；没生效的仍在用旧配置，回设备清单点「重启」重试`,
        );
      } else if (hot > 0) {
        notifierRef.current.info(`配置已生效：${hot} 个会话已按新配置运行（未改连接标识的主机不断连）`);
      }
      await refreshSessions();
    },
    [client, sessions, refreshSessions],
  );

  const configCommands = useConfigCommands({ client, notifier, refreshConfigs, reloadSessionsUsing });
  return useMemo<BackendController>(
    () => ({
      ...sessionCommands,
      ...configCommands,
      ...edits,
      ...ops,
      client,
      health,
      sessions,
      sessionsReady,
      activeSession,
      setActiveSession,
      catalog,
      eventPlans,
      auditEntries: audit.entries,
      auditOlder: audit.older,
      auditFilter: audit.filter,
      setAuditFilter: audit.setFilter,
      auditError: audit.error,
      auditLoaded: audit.loaded,
      loadAuditOlder: audit.loadOlder,
      configList,
      refreshing,
      refreshAll,
      refreshSessions,
      refreshConfigs,
      logLevel: logLevel.level,
      backendError,
      sessionsError,
      configError,
      setLogLevel: logLevel.set,
      overview: serverOps.overview,
      refreshOverview: serverOps.refreshOverview,
      burst: serverOps.burst,
    }),
    [
      sessionCommands,
      configCommands,
      edits,
      ops,
      client,
      health,
      sessions,
      sessionsReady,
      activeSession,
      catalog,
      eventPlans,
      audit.entries,
      audit.older,
      audit.filter,
      audit.setFilter,
      audit.error,
      audit.loaded,
      audit.loadOlder,
      configList,
      refreshing,
      refreshAll,
      refreshSessions,
      refreshConfigs,
      logLevel.level,
      logLevel.set,
      backendError,
      sessionsError,
      configError,
      serverOps.overview,
      serverOps.refreshOverview,
      serverOps.burst,
    ],
  );
}
