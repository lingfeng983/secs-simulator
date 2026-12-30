import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createClient, readApiBase, saveApiBase } from '../api';
import { inDesktopShell, tauriInvoke, type ShellConnection } from '../shared/lib/tauri';
import { useBackend } from '../state/useBackend';
import { usePreferences, type ThemePreference } from '../state/usePreferences';
import { usePersistentState } from '../state/usePersistentState';
import { useInputDraftCache } from '../state/useInputDraftCache';
import { useMessageFeed } from '../state/useMessageFeed';
import { useVisibilityInterval } from '../state/useVisibilityInterval';
import { useToasts } from '../state/useToasts';
import { OPEN_MONITOR_EVENT } from '../shared/lib/monitorEvents';
import { useEventStream, type NoticeWire } from '../state/useEventStream';
import { useDirtyDraftNames, getDraftSnapshot, isDirtySnapshot, loadDraft, setDraftModifiedMs, waitForSelfSave, DRAFT_SAVE_EVENT } from '../state/configDraftStore';
import { ToastHost } from '../shared/ui/ToastHost';
import { CommandPalette } from '../shared/ui/CommandPalette';
import { ShortcutHelp, type ShortcutHint } from '../shared/ui/ShortcutHelp';
import { Modal } from '../shared/ui/Modal';
import { ConfirmModal } from '../shared/ui/ConfirmModal';
import { FieldRow } from '../shared/ui/FieldLabel';
import { useHotkeys } from '../shared/ui/useHotkeys';
import { errorReason } from '../shared/lib/errorReason';
import { CONFIG_SECTION_NAMES, sectionsFromText } from '../shared/lib/configSections';
import type { CommandItem } from '../shared/lib/command';

import { NAV_ITEMS, routeTitle } from './layout/navigation';
import { Sidebar, type SidebarDevice } from './layout/Sidebar';
import { Titlebar } from './layout/Titlebar';

import { parseHash, toHash, useRoute, type DevicePage, type DeviceZone, type HostPage, type HostZone } from './router';
import { buildCommandItems } from './commandItems';
import { useHostsV2, hostPhaseLabel, hostPhaseTone } from '../state/useHostsV2';
import { useRegions } from '../state/useRegions';
import { useUpdateCheck } from '../state/useUpdateCheck';
import { TabBar, type TabCloseMode } from './layout/TabBar';
import { GeneralSettingsModal } from './layout/GeneralSettingsModal';
import { UpdateModal } from './layout/UpdateModal';
import { contextHelpFor } from './layout/contextHelp';
import { MONITOR_W_DEFAULT } from './layout/monitorWidth';
import { DEVICE_STATUS_LABEL, deviceStatus } from '../shared/lib/deviceStatus';
import { nextTabAfterClose, canonicalizeDeviceTabs, deviceTabLabel, tabIdForRoute, upsertTab, type AppTab } from './layout/tabs';
import { devicePageLabel, hostPageLabel } from './labels';
import {
  DevicePageView,
  HostDetailPage,
  HostListPage,
  HostTemplatePage,
  PageLoading,
  SvidTemplatePage,
  SystemPage,
  TemplatePage,
  WorkbenchPage,
} from './lazyPages';
import { MessageMonitorDrawer, type MonitorScope, type MonitorTarget } from '../features/panels/MessageMonitorDrawer';

/** SSE 类型化通知的保留条数(事件流 feed 用)。 */
const MAX_LIVE_EVENTS = 200;

/**
 * 「一页只有一张表」的主页面：设备清单 / 主机清单 / 主机模板 / 设备模板 /
 * 参数模板 / 审计。这些页面的表格要吃满页面剩余高度，内容溢出后才滚动，
 * 而不是刚过 62vh 就在页面中间开一条滚动条。
 */
const SINGLE_TABLE_PAGES: ReadonlySet<string> = new Set([
  'workbench', 'hosts', 'host-templates', 'templates', 'svid-templates', 'system',
]);

/** 2.x/3.0 早期的消息子页 hash：页面已下线，命中时自动拉开右侧监控抽屉。
 *  注意只认 2.x 的无区写法（`#/device/{id}/messages`）——3.0 运行区现在有
 *  真正的「消息发送」页（`runtime/messages`），进那页不该弹抽屉。 */
const LEGACY_MONITOR_HASH = /^#\/(?:device\/[^/]+\/messages|hosts\/[^/]+\/runtime\/monitor)(?:[?#]|$)/;

/** 常驻标签：任何时候都留着，保证关完标签后还有地方可去。 */
const WORKBENCH_TAB: AppTab = { id: 'workbench', label: '设备清单', hash: '#/workbench' };

/** 快捷键说明表。 */
const SHORTCUTS: readonly ShortcutHint[] = [
  { keys: 'Ctrl+K', description: '打开命令面板：跳页面、找 CEID、执行动作' },
  { keys: 'Ctrl+S', description: '保存当前配置页（有未保存改动时）' },
  { keys: 'Alt+C / Alt+R', description: '在设备/主机的配置区与运行区之间切换' },
  /* 「1..6」按实际入口数写：NAV_ITEMS 目前 6 个（设备清单 / 主机清单 /
     主机模板 / 设备模板 / 参数模板 / 审计）。以前写死 "1..9 / 0"，
     用户按 7 什么也不会发生。 */
  { keys: `1..${Math.min(NAV_ITEMS.length, 10)}`, description: '跳到对应的导航入口' },
  { keys: 'R', description: '立即刷新所有数据' },
  { keys: '/', description: '聚焦当前页面的搜索框' },
  { keys: '[', description: '收起 / 展开导航栏' },
  { keys: '?', description: '打开帮助：当前页面说明与这张快捷键表' },
  { keys: 'Esc', description: '关闭浮层' },
];

/**
 * 应用外壳（精简后的信息架构）。
 *
 * <p>hash 路由:<code>#/workbench</code>(总览+会话管理)、
 * <code>#/device/{id}/{page}</code>、<code>#/system/audit</code>。
 * 事件流/报文/事件流日志等全局页已精简;设备页一页一能力
 * (曲线/事件/报警/目录/配置/发送/压测/主机模拟/采集)。</p>
 */
export function App(): JSX.Element {
  const [connOpen, setConnOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  /** 打开过的页面标签；工作台标签常驻，其余可关闭。 */
  const [tabs, setTabs] = usePersistentState<AppTab[]>('secs.ui.tabs', [WORKBENCH_TAB]);
  /** 关标签前待确认：标签里还有未保存的配置改动。 */
  const [pendingClose, setPendingClose] = useState<{ next: AppTab[]; landing: string | null; label: string } | null>(null);
  const [draftBase, setDraftBase] = useState('');
  const [shellConn, setShellConn] = useState<ShellConnection | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  /** 右侧实时消息监控：展开状态与宽度都记住，收起后不占版面。 */
  const [monitorOpen, setMonitorOpen] = usePersistentState<boolean>('secs.ui.monitor.open', false);
  const [monitorWidth, setMonitorWidth] = usePersistentState<number>('secs.ui.monitor.width', MONITOR_W_DEFAULT);
  const [liveEvents, setLiveEvents] = useState<NoticeWire[]>([]);

  const notifier = useToasts();
  const { preferences, update, resolvedTheme } = usePreferences();
  /* 后端地址改变时整页重载，这里只需按当前地址建一次客户端 */
  const client = useMemo(() => createClient(), []);
  const [route, navigate] = useRoute(preferences.activeTab);
  /* 明细轮询按页面需要：设备页才 3 秒一拉目录与事件计划，其余页面降到 30 秒
     （命令面板的「查看 SVID」也从目录取条目，所以不是完全停掉）。 */
  const backend = useBackend(client, notifier, {
    sessionDetailHot: route.name === 'device',
    auditHot: route.name === 'system' && route.page === 'audit',
  });
  /* 启动后自动查一次 GitHub 最新版本；后端可用后才查，失败不主动打扰 */
  const updateCheck = useUpdateCheck(client, backend.health !== null);

  const hostV2 = useHostsV2(client);
  /* 稳定引用：SSE 回调的依赖数组里不能放每次渲染都新建的 hostV2 对象 */
  const applyHostPhase = hostV2.applyPhase;
  /* 主机清单只有一个主人：轮询放在这里（App 持有 hostV2），
     详情页不要再自己拉同一份数据——同一份主机列表被两个地方同时刷，
     后端收到两倍请求，两边的快照还可能先后到达、把相位显示搞乱。
     相位变化另有 SSE 就地更新（applyPhase），这里补的是列表里的其余字段。 */
  const refreshHosts = hostV2.refresh;
  useVisibilityInterval(() => void refreshHosts(), 2_000, route.name === 'host');
  /* 列表页也要兜底轮询：SSE 丢失/相位事件与动作刷新交错时，按钮状态
     （open 决定「连接 / 断开」）只能靠重拉列表收敛 */
  useVisibilityInterval(() => void refreshHosts(), 5_000, route.name === 'hosts');
  const regions = useRegions();

  /* 哪些配置还有未保存改动：标签页、侧栏、关闭确认都要用同一份判据。
     草稿仓库按配置名存，标签 id 是 `device:{配置名}`，这里换算一次。 */
  const dirtyNames = useDirtyDraftNames();
  const dirtyTabIds = useMemo(() => {
    const ids = new Set<string>();
    for (const name of dirtyNames) {
      ids.add(`device:${name}`);
    }
    return ids;
  }, [dirtyNames]);

  /* 有未保存改动时离开页面要拦一下：草稿存在 sessionStorage 里，
     刷新不会丢，但用户并不知道这件事——先问一次比事后解释便宜。 */
  useEffect(() => {
    if (dirtyNames.size === 0) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      /* 老浏览器靠 returnValue 触发提示文案；现代浏览器忽略具体文字 */
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirtyNames.size]);

  /** 打开「连接设置」：桌面壳内显示当前模式并预填远程地址；浏览器环境维持 localStorage 编辑。 */
  const openConnection = useCallback(() => {
    if (inDesktopShell) {
      setShellConn(null);
      setDraftBase('');
      void tauriInvoke<ShellConnection>('connection_info')
        .then((info) => {
          setShellConn(info);
          setDraftBase(info.mode === 'remote' ? info.url : '');
        })
        .catch(() => setShellConn(null));
    } else {
      setDraftBase(readApiBase());
    }
    setConnOpen(true);
  }, [client]);

  /** 桌面壳内切换后端：local 或远程地址；成功后整页重载（boot 重新取地址）。 */
  const applyShellConnection = useCallback(
    async (target: string) => {
      try {
        await tauriInvoke('switch_backend', { target });
        window.location.reload();
      } catch (error) {
        const raw = String(error);
        console.error('切换后端失败', error);
        notifier.error('切换后端失败', `${errorReason(raw, '请检查目标地址后重试')}；原始详情已写入控制台`);
      }
    },
    [notifier],
  );

  /** 横幅只给稳定原因和下一步动作；原始异常复制到剪贴板，同时留在控制台。 */
  const copyErrorDetail = useCallback((raw: string) => {
    console.error('界面错误详情', raw);
    const write = navigator.clipboard?.writeText(raw);
    if (write === undefined) {
      notifier.info('详情已写入控制台', '按 F12 打开开发者工具查看');
      return;
    }
    void write.then(
      () => notifier.success('详情已复制', '可以贴给支持人员排查'),
      () => notifier.info('详情已写入控制台', '按 F12 打开开发者工具查看'),
    );
  }, [notifier]);

  /* 横幅上不再摆原始异常，但排查线索不能丢：一处变化记一条到控制台。 */
  useEffect(() => {
    if (backend.backendError !== '') {
      console.error('后端不可达', backend.backendError);
    }
  }, [backend.backendError]);
  useEffect(() => {
    if (backend.configError !== '') {
      console.error('读取配置目录失败', backend.configError);
    }
  }, [backend.configError]);
  useEffect(() => {
    if (backend.sessionsError !== '') {
      console.error('读取设备会话清单失败', backend.sessionsError);
    }
  }, [backend.sessionsError]);

  const { liveMessages, reloadMessageHistory, loadMessageHistory, enqueueMessages } =
    useMessageFeed(client);

  /* 事件流:报文进 liveMessages（消息监视面板），类型化通知进 liveEvents。 */
  const readConfigRef = useRef(backend.readConfig);
  readConfigRef.current = backend.readConfig;
  const notifierRef = useRef(notifier);
  notifierRef.current = notifier;
  /** 编排触发通知的节流时间戳（毫秒）：200ms 合并帧不能每帧都拉一次总览。 */
  const planRefreshAt = useRef(0);

  /**
   * 别处保存了同一份配置。
   *
   * <p>以前只刷新配置目录，草稿一声不响地留在旧内容上：用户接着改、点保存，
   * 才在最后一步吃到 409 冲突。现在先比对磁盘与本地基线——</p>
   * <ul>
   *   <li>磁盘没变（多半就是我们自己刚存的）：什么都不做；</li>
   *   <li>磁盘变了但本地干净：直接同步到最新，并说一声；</li>
   *   <li>磁盘变了且本地有改动：只提示，绝不覆盖——覆盖就等于替用户丢改动。</li>
   * </ul>
   */
  /* 首轮健康检查还没回包时，config 请求先失败也会落在 configError：
     这类网络错误本质是「连不上后端」，不能误导成文件系统目录权限。 */
  const backendUnreachableFromConfig = backend.configError !== ''
    && errorReason(backend.configError, '') === '连不上后端';
  const handleConfigChanged = useCallback(async (name: string) => {
    if (name === '') {
      return;
    }
    /* 本端自写触发的 SSE 可能先于保存响应到达：等在途自写完成后再读最新快照，
       不能拿 await 之前的旧快照去判「别处更新」（会把自己刚存的内容误报成别人改的）。 */
    await waitForSelfSave(name);
    const snapshot = getDraftSnapshot(name);
    if (snapshot.status !== 'ready') {
      return;
    }
    try {
      const fresh = await readConfigRef.current(name);
      const latest = getDraftSnapshot(name);
      if (fresh === null || latest.status !== 'ready' || fresh.text === latest.baselineText) {
        return;
      }
      /* 按段比较磁盘与基线：后端 prettyPrint 后的键序/缩进差异不算外部更新 */
      const disk = sectionsFromText(fresh.text);
      const sectionDiffers = disk.ok && latest.parseable
        ? CONFIG_SECTION_NAMES.some((section) => disk.canonicals[section] !== latest.baseline[section])
        : true;
      if (!sectionDiffers) {
        setDraftModifiedMs(name, fresh.modifiedMs, fresh.text);
        return;
      }
      if (isDirtySnapshot(latest)) {
        notifierRef.current.warn(
          `${name} 已在别处更新`,
          '你本地的草稿仍保留。可在「版本历史 → 对比当前草稿」先看差异，保存时会提示冲突。',
        );
        return;
      }
      await loadDraft(name, async () => fresh, { force: true });
      notifierRef.current.info(`${name} 已同步`, '内容已在其他窗口保存，这里已跟随到最新版本。');
    } catch {
      /* 读不到就保持现状：下一次保存仍会被 If-Match 拦下 */
    }
  }, []);

  useEventStream(client, preferences.pauseStream, {
    onFlush: (batch) => {
      enqueueMessages(batch);
    },
    onReconnected: reloadMessageHistory,
    /* 暂停期间缓冲写满导致丢报文：把条数报出来，否则用户看到的是
       "中间本来就没有报文"——那不是事实，是被丢掉了。 */
    onDropped: (count) => {
      notifier.warn(
        `事件流丢弃了 ${count} 条报文`,
        '暂停期间报文缓冲写满，最早的已被丢弃；恢复接收后会自动补拉一次历史',
      );
    },
    onNoticeEvent: useCallback(
      (notice: NoticeWire) => {
        setLiveEvents((previous) => {
          const next = [...previous, notice];
          return next.length > MAX_LIVE_EVENTS ? next.slice(next.length - MAX_LIVE_EVENTS) : next;
        });
        switch (notice.type) {
          case 'session':
            /* 设备控制状态迁移（ONLINE/OFFLINE）：工作台表格与侧栏状态点要跟上 */
            void backend.refreshSessions();
            break;
          case 'device-link':
            /* 设备链路相位（STARTING/LISTENING/CONNECTED/DISCONNECTED/FAILED）：
               会话列表里的 state 就是它，重拉一次即同步。
               payload 带的是 ULID 形式的 deviceId，与列表行对不上，不做增量合并。 */
            void backend.refreshSessions();
            break;
          case 'alarm':
            /* 报警置位/清除：会话行上的 activeAlarms 等计数跟着变 */
            void backend.refreshSessions();
            break;
          case 'plan-fired':
            /* 编排触发在 200ms 合并帧里成批到达：不能每帧都拉一次总览，
               2 秒内至多一次，其余缺口交给 5 秒兜底轮询。 */
            if (Date.now() - planRefreshAt.current >= 2_000) {
              planRefreshAt.current = Date.now();
              void backend.refreshOverview();
            }
            break;
          case 'host-link':
            /* 主机链路相位：payload 的 phase 与列表字段同值域，就地改这一台，
               不重拉整个列表（自动重连会反复切相位，重拉会闪）。 */
            applyHostPhase(
              typeof notice.data.hostId === 'string' ? notice.data.hostId : '',
              notice.data.phase,
            );
            break;
          case 'config-changed': {
            /* 配置保存/新建/删除：设备清单与配置目录跟着变（新配置是"未启动的设备"） */
            void backend.refreshConfigs();
            const name = typeof notice.data.name === 'string' ? notice.data.name : '';
            if (notice.data.action === 'delete') {
              /* 删配置时后端会先停掉用它的会话：设备清单也要跟上 */
              void backend.refreshSessions();
            } else if (name !== '') {
              /* 别处保存了同一份配置：干净草稿自动跟上，脏草稿只提示不覆盖 */
              void handleConfigChanged(name);
            }
            break;
          }
          default:
            break;
        }
      },
      [backend, applyHostPhase, handleConfigChanged],
    ),
  });

  /** 兼容旧面板 id 的导航:面板与命令面板都只会说"去 config / 去 sessions"这类话。 */
  const goTo = useCallback(
    (id: string) => {
      if (id.startsWith('device-tab:')) {
        /* 旧面板 id:映射进两段式（定义类页签迁到配置区，其余旧 id 归运行区首页） */
        const [, sessionId, tab] = id.split(':');
        const mapped: Record<string, [DeviceZone, DevicePage]> = {
          svids: ['config', 'svids'],
        };
        const hit = mapped[tab] ?? ['runtime', 'plans'];
        navigate({ name: 'device', sessionId, zone: hit[0], page: hit[1] });
        return;
      }
      if (id.startsWith('device-zone:')) {
        const [, sessionId, zone] = id.split(':');
        navigate({ name: 'device', sessionId, zone: zone as DeviceZone, page: zone === 'config' ? 'overview' : 'plans' });
        return;
      }
      if (id.startsWith('device-page:')) {
        const [, sessionId, zone, page] = id.split(':');
        navigate({ name: 'device', sessionId, zone: zone as DeviceZone, page: page as DevicePage });
        return;
      }
      if (id.startsWith('host-open:')) {
        /* 从左侧菜单/列表进主机，默认落在运行区；配置区由实例头上的切换按钮进入。 */
        navigate({ name: 'host', hostId: id.slice('host-open:'.length), zone: 'runtime', page: 'messages' });
        return;
      }
      if (id.startsWith('host-zone:')) {
        const [, hostId, zone] = id.split(':');
        navigate({ name: 'host', hostId, zone: zone as HostZone, page: zone === 'config' ? 'overview' : 'messages' });
        return;
      }
      if (id.startsWith('host-page:')) {
        const [, hostId, zone, page] = id.split(':');
        navigate({ name: 'host', hostId, zone: zone as HostZone, page: page as HostPage });
        return;
      }
      if (id === 'hosts') {
        navigate({ name: 'hosts' });
        return;
      }
      if (id === 'host-templates') {
        navigate({ name: 'host-templates' });
        return;
      }
      if (id === 'svid-templates') {
        navigate({ name: 'svid-templates' });
        return;
      }
      if (id.startsWith('device:')) {
        navigate({ name: 'device', sessionId: id.slice('device:'.length), zone: 'runtime', page: 'plans' });
        return;
      }
      if (id.startsWith('device-open:')) {
        /* 「打开设备」只有一个落点：设备本身，默认落在运行区（要动手的页在前面）。
           设备启没启动不影响打开哪一页——运行数据要等启动后才有，但页面骨架不分家。 */
        navigate({ name: 'device', sessionId: id.slice('device-open:'.length), zone: 'runtime', page: 'plans' });
        return;
      }
      switch (id) {
        case 'workbench':
        case 'sessions':
          navigate({ name: 'workbench' });
          return;
        case 'audit':
          navigate({ name: 'system', page: 'audit' });
          return;
        case 'templates':
          navigate({ name: 'templates' });
          return;
        default: {
          /* 认不出的面板 id：有当前设备就去运行区首页，否则回工作台。
             不再有 `catalog` 这类历史别名——它们只会把点错的东西带到别的页。 */
          const sessionId = backend.activeSession;
          if (sessionId !== '') {
            navigate({ name: 'device', sessionId, zone: 'runtime', page: 'plans' });
          } else {
            navigate({ name: 'workbench' });
          }
        }
      }
    },
    [backend.activeSession, navigate],
  );

  /* 切页面时立刻拉一次新数据：不要让用户盯着上一页的旧值。
     用 ref 取最新的 refreshAll，避免闭包里钉住旧的 activeSession。 */
  const refreshRef = useRef(backend.refreshAll);
  refreshRef.current = backend.refreshAll;

  /* 每条路由一个自己的 key：设备模板与参数模板以前共用 'templates'，
     两页之间切换时 key 不变，下面的刷新 effect 就不触发，
     参数模板页拿到的还是上一页的数据。 */
  const routeKey = route.name === 'device'
    ? `device:${route.sessionId}:${route.zone}:${route.page}`
    : route.name === 'host'
      ? `host:${route.hostId}:${route.zone}:${route.page}`
      : route.name === 'hosts' ? 'hosts'
        : route.name === 'host-templates' ? 'host-templates'
          : route.name === 'system' ? `system:${route.page}`
            : route.name === 'templates' ? 'templates'
              : route.name === 'svid-templates' ? 'svid-templates' : 'workbench';

  useEffect(() => {
    void refreshRef.current();
  }, [routeKey, client]);


  useEffect(() => {
    const open = () => setMonitorOpen(true);
    window.addEventListener(OPEN_MONITOR_EVENT, open);
    return () => window.removeEventListener(OPEN_MONITOR_EVENT, open);
  }, [setMonitorOpen]);

  /* 页面范围内缓存所有表单输入：切页签/切页面回来后草稿还在。 */
  useInputDraftCache(routeKey);

  /* 旧消息深链会被路由收口到运行区首页；顺手把抽屉拉开，
     否则用户从旧书签/收藏夹进来会以为"消息页面怎么没了"。 */
  useEffect(() => {
    if (LEGACY_MONITOR_HASH.test(window.location.hash)) {
      setMonitorOpen(true);
    }
  }, [routeKey, setMonitorOpen]);

  const monitorScope: MonitorScope = route.name === 'device'
    ? { kind: 'device', id: route.sessionId }
    : route.name === 'host'
      ? { kind: 'host', id: route.hostId }
      : { kind: 'none', id: '' };

  /* 抽屉里一次只看一台设备或一台主机：把可选项一并给它，切换不跳页。
     区域一起带上——抽屉先按区域收窄，再在区域里选对象。 */
  const monitorTargets: MonitorTarget[] = [
    ...backend.sessions.map((session) => ({
      kind: 'device' as const,
      id: session.id,
      label: session.device === '' ? session.id : session.device,
      region: regions.deviceRegion(session.config ?? session.id),
    })),
    ...hostV2.hosts.map((host) => ({
      kind: 'host' as const,
      id: host.id,
      label: host.name,
      region: regions.hostRegion(host.id),
    })),
  ];

  /* 抽屉宽度：用户拖出来的值再按「通用设置」里的上下界夹一次 */
  const monitorW = Math.max(preferences.monitorMinW, Math.min(preferences.monitorMaxW, monitorWidth));

  /* ---------- 命令面板 ---------- */

  const commands = useMemo<CommandItem[]>(() => buildCommandItems({
    sessions: backend.sessions,
    hosts: hostV2.hosts,
    catalog: backend.catalog,
    activeSession: backend.activeSession,
    refreshAll: backend.refreshAll,
    goTo,
    resolvedTheme,
    preferences: {
      theme: preferences.theme,
      density: preferences.density,
      sidebarCollapsed: preferences.sidebarCollapsed,
    },
    update,
    openShortcuts: () => setHelpOpen(true),
    configs: backend.configList,
  }), [backend, hostV2.hosts, goTo, preferences.density, preferences.sidebarCollapsed,
    preferences.theme, resolvedTheme, update]);

  /* ---------- 快捷键 ---------- */

  useHotkeys(
    [
      { combo: 'mod+k', description: '命令面板', allowInInput: true, handler: () => setPaletteOpen(true) },
      {
        combo: 'mod+s',
        description: '保存当前配置页',
        /* 焦点在输入框里时也要能保存：改完一个字段顺手 Ctrl+S 是最常见的路径 */
        allowInInput: true,
        handler: () => window.dispatchEvent(new Event(DRAFT_SAVE_EVENT)),
      },
      {
        combo: 'alt+c',
        description: '切到配置区',
        handler: () => {
          if (route.name === 'device') {
            navigate({ name: 'device', sessionId: route.sessionId, zone: 'config', page: 'overview' });
          } else if (route.name === 'host') {
            navigate({ name: 'host', hostId: route.hostId, zone: 'config', page: 'overview' });
          }
        },
      },
      {
        combo: 'alt+r',
        description: '切到运行区',
        handler: () => {
          if (route.name === 'device') {
            navigate({ name: 'device', sessionId: route.sessionId, zone: 'runtime', page: 'plans' });
          } else if (route.name === 'host') {
            navigate({ name: 'host', hostId: route.hostId, zone: 'runtime', page: 'messages' });
          }
        },
      },
      { combo: '?', description: '快捷键表', handler: () => setHelpOpen((previous) => !previous) },
      { combo: 'r', description: '刷新', handler: () => void backend.refreshAll() },
      { combo: '/', description: '聚焦搜索', handler: () => focusSearch() },
      { combo: '[', description: '收起 / 展开导航', handler: () => update({ sidebarCollapsed: !preferences.sidebarCollapsed }) },
      {
        combo: 'escape',
        description: '关闭浮层',
        handler: () => {
          setPaletteOpen(false);
          setHelpOpen(false);
        },
      },
      ...NAV_ITEMS.slice(0, 10).map((item, index) => ({
        combo: index === 9 ? '0' : String(index + 1),
        description: `跳到 ${item.label}`,
        handler: () => goTo(item.id),
      })),
    ],
    /* 浮层打开时只放行 Esc：否则在对话框里按 1..9 会在背后跳页、r 会触发全量刷新 */
    !paletteOpen && !helpOpen && !connOpen,
  );

  /* ---------- 布局 ---------- */

  /* 页签标题用设备名；没启动的设备路由 key 是配置文件名，去掉 .json 再显示。
     身份与名字都按配置归一：同一台设备无论地址里写的是文件名还是会话 id，
     都是同一个页签、同一个名字（2026-11-18 用户反馈"一台设备会开两个页签"）。 */
  const deviceName = route.name === 'device'
    ? deviceTabLabel(route.sessionId, backend.sessions, backend.configList)
    : '';
  const devicePageDescription = route.name === 'device'
    ? devicePageLabel(route.zone, route.page)
    : '';
  /* 顶栏只显示一行紧凑路径：当前对象 › 区域 / 子页。
     分组名（设备清单 / 主机清单）与长说明都不再占位置。 */
  const zoneLabel = (zone: string): string => (zone === 'config' ? '配置区' : '运行区');
  const hostTitle = route.name === 'host'
    ? (() => {
      const host = hostV2.find(route.hostId);
      const label = host === null ? route.hostId : `${host.name} · ${host.id}`;
      const page = route.zone === 'config'
        ? hostPageLabel('config', route.page)
        : hostPageLabel('runtime', route.page);
      return { group: '', label, description: `${zoneLabel(route.zone)} / ${page}` };
    })()
    : null;
  const title = route.name === 'device'
    ? {
      group: '',
      label: deviceName,
      description: `${zoneLabel(route.zone)} / ${devicePageDescription}`,
    }
    : route.name === 'host' && hostTitle !== null
      ? hostTitle
      : routeTitle(route);

  /* ---------- 顶部页面标签 ----------
     一个设备 / 一台主机 / 一个独立页各占一个标签；在子页之间切换只更新该标签
     最后停留的地址，切回来还落在刚才那一页，又不会把顶栏开成一长排。 */
  const currentTabId = tabIdForRoute(route, backend.sessions, backend.configList);
  const currentHash = toHash(route);
  const currentTabLabel = route.name === 'device'
    ? (deviceName === '' ? '设备' : deviceName)
    : route.name === 'host'
      ? (hostV2.find(route.hostId)?.name ?? '主机')
      : (title.label === '' ? '设备清单' : title.label);
  useEffect(() => {
    setTabs((previous) => upsertTab(previous, {
      id: currentTabId, label: currentTabLabel, hash: currentHash,
    }));
  }, [currentTabId, currentTabLabel, currentHash, setTabs]);

  /* 以前存下来的页签可能带着两种身份（配置文件全名 / 会话 id），或者是设备重启前
     的旧会话 id：按当前会话表归一一次，同一台设备只留一个标签。
     归一不需要改动时返回原数组，轮询刷新不会造成无谓的重渲染。 */
  useEffect(() => {
    setTabs((previous) => canonicalizeDeviceTabs(
      previous, backend.sessions, backend.configList, currentTabId, currentHash,
    ));
  }, [backend.sessions, backend.configList, currentTabId, currentHash, setTabs]);

  const selectTab = (tab: AppTab) => navigate(parseHash(tab.hash));

  /** 真正执行关闭：`landing` 非空表示当前页被关掉了，要跳到落点。 */
  const applyCloseTabs = (next: AppTab[], landing: string | null) => {
    setTabs(next);
    if (landing !== null) {
      navigate(parseHash(landing));
    }
  };

  const closeTab = (tab: AppTab) => {
    const rest = tabs.filter((item) => item.id !== tab.id);
    const next = rest.length > 0 ? rest : [WORKBENCH_TAB];
    const landing = tab.id === currentTabId
      ? (nextTabAfterClose(tabs, tab.id)?.hash ?? '#/workbench')
      : null;
    /* 还有未保存改动：先问一次，别让一次误点关掉改了半天的配置 */
    if (dirtyTabIds.has(tab.id)) {
      setPendingClose({ next, landing, label: tab.label });
      return;
    }
    applyCloseTabs(next, landing);
  };

  /**
   * 右键菜单的批量关闭。
   *
   * <p>工作台标签任何模式下都留着——它是唯一保证"总有地方可去"的锚点。
   * 关掉的如果是当前页，落到保留下来的最后一个标签上。</p>
   */
  const closeManyTabs = (target: AppTab, mode: TabCloseMode) => {
    const at = tabs.findIndex((item) => item.id === target.id);
    let next: AppTab[] = tabs;
    switch (mode) {
      case 'self':
        next = tabs.filter((item) => item.id !== target.id);
        break;
      case 'others':
        next = tabs.filter((item) => item.id === target.id || item.id === 'workbench');
        break;
      case 'left':
        next = tabs.filter((item, index) => index >= at || item.id === 'workbench');
        break;
      case 'right':
        next = tabs.filter((item, index) => index <= at || item.id === 'workbench');
        break;
      case 'all':
        next = tabs.filter((item) => item.id === 'workbench');
        break;
      default:
        break;
    }
    if (next.length === 0) {
      next = [WORKBENCH_TAB];
    }
    const landing = next.some((item) => item.id === currentTabId)
      ? null
      : (next.find((item) => item.id === target.id) ?? next[next.length - 1]).hash;
    /* 这一批里只要有一个标签还脏着，就问一次；关掉后草稿仍在，
       但"我要丢掉它"必须是用户明确说过的 */
    const closingDirty = tabs.filter(
      (item) => !next.some((kept) => kept.id === item.id) && dirtyTabIds.has(item.id),
    );
    if (closingDirty.length > 0) {
      setPendingClose({
        next,
        landing,
        label: `${closingDirty.length} 个还有未保存改动的标签（${closingDirty.map((item) => item.label).join('、')}）`,
      });
      return;
    }
    applyCloseTabs(next, landing);
  };

  const sidebarDevices: SidebarDevice[] = [
    ...backend.sessions.map((session) => ({
      id: session.id,
      label: `${session.device}`,
      state: session.state,
      controlState: session.controlState,
      template: backend.configList.find((entry) => entry.name === session.config)?.template ?? '',
      config: session.config,
      region: regions.deviceRegion(session.config ?? session.id),
      dirty: dirtyNames.has(session.config ?? ''),
    })),
    /* 数据库里还没启动的设备也进树：和已启动的设备长得一样，点「启动」才创建会话 */
    ...backend.configList
      .filter((entry) => !backend.sessions.some((session) => session.config === entry.name))
      .map((entry) => ({
        id: entry.name,
        label: entry.name.replace(/\.json$/i, ''),
        state: 'CLOSED',
        template: entry.template ?? '',
        config: entry.name,
        region: regions.deviceRegion(entry.name),
        dirty: dirtyNames.has(entry.name),
      })),
  ];

  const panelProps = {
    backend,
    notifier,
    preferences,
    updatePreferences: update,
    goTo,
    liveEvents,
    messages: liveMessages,
    regions,
  };

  return (
    <div
      className={`app${preferences.sidebarCollapsed ? ' sidebar-collapsed' : ''}${monitorOpen ? ' monitor-open' : ''}`}
      /* 宽度用 CSS 变量驱动 grid 布局：拖动时只改这一个变量，不重排 DOM。
         监控抽屉再宽也不超过窗口的 46%：窄窗口下不把内容区压成一条缝。 */
      style={{
        /* 字号调到 18px 时文字比 13px 基准宽近四成，侧栏还按原来的 px 宽会截断标签 */
        '--sidenav-w': `calc(${preferences.sidebarWidth}px * var(--font-scale))`,
        '--monitor-w': `min(${monitorW}px, 46vw)`,
      } as CSSProperties}
    >
      {/* 顶部信息栏横跨整个窗口：左栏、内容、右侧监控都从它下面开始 */}
      <Titlebar
        refreshing={backend.refreshing}
        onRefresh={() => void backend.refreshAll()}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenConnection={openConnection}
        onOpenSettings={() => setSettingsOpen(true)}
        resolvedTheme={resolvedTheme}
        onToggleTheme={() => update({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' })}
        onShowHelp={() => setHelpOpen(true)}
        monitorOpen={monitorOpen}
        toggleMonitor={() => setMonitorOpen((previous) => !previous)}
        updateAvailable={updateCheck.status?.updateAvailable === true}
        latestVersion={updateCheck.status?.latestVersion ?? ''}
        onOpenUpdate={() => setUpdateOpen(true)}
      />

      <div className="app-body">
        <Sidebar
          route={route}
          devices={sidebarDevices}
          hostInstances={hostV2.hosts}
          onNavigateHost={(hostId) => goTo(`host-open:${hostId}`)}
          collapsed={preferences.sidebarCollapsed}
          width={preferences.sidebarWidth}
          onResize={(sidebarWidth) => update({ sidebarWidth })}
          onNavigate={navigate}
          onToggleCollapse={() => update({ sidebarCollapsed: !preferences.sidebarCollapsed })}
          regions={regions}
          minWidth={preferences.sidebarMinW}
          maxWidth={preferences.sidebarMaxW}
        />

        <div className="main-col">
          <TabBar
            tabs={tabs}
            activeId={currentTabId}
            onSelect={selectTab}
            onClose={closeTab}
            onCloseMany={closeManyTabs}
            dirtyIds={dirtyTabIds}
          />

          {(backend.backendError !== '' || backendUnreachableFromConfig) && (
            <div className="alert-bar" role="alert">
              <span>
                {backendUnreachableFromConfig && backend.backendError === ''
                  ? '连不上后端：读取配置目录时网络请求失败'
                  : `后端不可达：${errorReason(backend.backendError, '连接失败，请检查后端地址')}`}
                ；请确认后端服务已启动，或在「连接设置」里核对后端地址
              </span>
              <button type="button" onClick={() => void backend.refreshAll()} title="立即重新连接后端">
                重试
              </button>
              <button type="button" onClick={openConnection} title="打开连接设置，修改后端服务地址">
                连接设置
              </button>
              <button type="button" onClick={() => copyErrorDetail(backend.backendError || backend.configError)} title="复制原始错误给支持人员">
                复制详情
              </button>
            </div>
          )}

          {/* health 正常但配置目录读不到时，侧栏会是一片"没有设备"；
              不给一句解释的话，用户只能怀疑是自己没建。 */}
          {backend.backendError === '' && !backendUnreachableFromConfig && backend.configError !== '' && (
            <div className="alert-bar" role="alert">
              <span>读取配置目录失败：{errorReason(backend.configError, '目录暂时读不到')}；请检查配置目录权限</span>
              <button type="button" onClick={() => void backend.refreshConfigs()} title="立即重试">
                重试
              </button>
              <button type="button" onClick={() => copyErrorDetail(backend.configError)} title="复制原始错误给支持人员">
                复制详情
              </button>
            </div>
          )}

          {/* health 正常但会话清单读不到：设备清单会静默显示成"没有设备"。
              与 configError 分开报，两种失败可能同时发生。 */}
          {backend.backendError === '' && backend.sessionsError !== '' && (
            <div className="alert-bar" role="alert">
              <span>读取设备会话清单失败：{errorReason(backend.sessionsError, '清单暂时读不到')}；设备列表可能不完整</span>
              <button type="button" onClick={() => void backend.refreshSessions()} title="立即重试">
                重试
              </button>
              <button type="button" onClick={() => copyErrorDetail(backend.sessionsError)} title="复制原始错误给支持人员">
                复制详情
              </button>
            </div>
          )}

          <main className={`content${SINGLE_TABLE_PAGES.has(route.name) ? ' content--table-page' : ''}`}>
            <Suspense fallback={<PageLoading />}>
              {route.name === 'workbench' && <WorkbenchPage {...panelProps} />}
              {route.name === 'device' && (
                <DevicePageView {...panelProps} sessionId={route.sessionId} zone={route.zone} page={route.page} />
              )}
              {route.name === 'hosts' && <HostListPage {...panelProps} hosts={hostV2} />}
              {route.name === 'host' && (
                <HostDetailPage {...panelProps} hosts={hostV2} hostId={route.hostId} zone={route.zone} page={route.page} />
              )}
              {route.name === 'host-templates' && (
                <HostTemplatePage {...panelProps} hosts={hostV2} />
              )}
              {route.name === 'system' && <SystemPage {...panelProps} page={route.page} />}
              {route.name === 'templates' && <TemplatePage {...panelProps} />}
              {route.name === 'svid-templates' && <SvidTemplatePage {...panelProps} />}
            </Suspense>
          </main>
        </div>
      </div>

      <MessageMonitorDrawer
        open={monitorOpen}
        onClose={() => setMonitorOpen(false)}
        messages={liveMessages}
        scope={monitorScope}
        targets={monitorTargets}
        regions={regions}
        windowMin={preferences.monitorWindowMin}
        width={monitorW}
        minWidth={preferences.monitorMinW}
        maxWidth={preferences.monitorMaxW}
        onWidthChange={setMonitorWidth}
        onLoadHistory={loadMessageHistory}
      />

      <ToastHost toasts={notifier.toasts} onDismiss={notifier.dismiss} onDismissAll={notifier.dismissAll} />

      <CommandPalette open={paletteOpen} items={commands} onClose={() => setPaletteOpen(false)} />

      {/* 关闭带未保存改动的标签：草稿留在本机，但"丢掉它"要让用户点头 */}
      <ConfirmModal
        open={pendingClose !== null}
        title="关闭有未保存改动的标签？"
        danger
        confirmLabel="关闭标签"
        message={pendingClose === null
          ? ''
          : `「${pendingClose.label}」还有未保存的配置改动。关闭标签不会写回配置文件，草稿仍保留在本机，重新打开这台设备还能接着改。`}
        onClose={() => setPendingClose(null)}
        onConfirm={() => {
          const pending = pendingClose;
          setPendingClose(null);
          if (pending !== null) {
            applyCloseTabs(pending.next, pending.landing);
          }
        }}
      />

      <Modal
        open={connOpen}
        title="连接设置"
        onClose={() => setConnOpen(false)}
        footer={
          <>
            <button type="button" onClick={() => setConnOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                if (inDesktopShell) {
                  /* 桌面壳：留空切回本机后端，填地址切远程（壳会停掉本机进程） */
                  void applyShellConnection(draftBase.trim() === '' ? 'local' : draftBase.trim());
                  return;
                }
                const previous = readApiBase();
                saveApiBase(draftBase);
                if (previous !== readApiBase()) {
                  window.location.reload();
                  return;
                }
                setConnOpen(false);
                notifier.info('后端地址未变化');
              }}
            >
              保存并重载
            </button>
          </>
        }
      >
        {inDesktopShell && (
          <p className="hint">
            当前：
            {shellConn === null
              ? '未知'
              : shellConn.mode === 'local'
                ? `本机后端（${shellConn.url}）`
                : `远程服务端（${shellConn.url}）`}
          </p>
        )}
        <div className="modal-form">
          <FieldRow
            label="后端地址"
            help={inDesktopShell
              ? '填远程服务端地址（如 http://192.168.1.10:8080）切换到远程，本机后端会停止；留空切回本机。远程端直接访问，不需要任何令牌或账号。'
              : '默认同源访问；要把这个界面指向另一台机器上的运行时后端，填它的地址（如 http://192.168.1.10:8080），保存后页面重载。'}
          >
            <input
              value={draftBase}
              onChange={(event) => setDraftBase(event.target.value)}
              placeholder={inDesktopShell ? '留空 = 本机后端' : '留空 = 本机（http://127.0.0.1:端口）'}
              aria-label="后端地址"
            />
          </FieldRow>
        </div>
      </Modal>

      <ShortcutHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        hints={SHORTCUTS}
        contextHelp={contextHelpFor(route)}
      />

      <GeneralSettingsModal
        open={settingsOpen}
        preferences={preferences}
        onChange={update}
        onClose={() => setSettingsOpen(false)}
        logLevel={backend.logLevel}
        onLogLevel={(level) => void backend.setLogLevel(level)}
        onResetMonitorWidth={() => setMonitorWidth(MONITOR_W_DEFAULT)}
      />

      <UpdateModal
        open={updateOpen}
        status={updateCheck.status}
        checking={updateCheck.checking}
        error={updateCheck.error}
        currentVersion={backend.health?.version ?? ''}
        client={backend.client}
        onCheck={() => void updateCheck.refresh()}
        onClose={() => setUpdateOpen(false)}
      />
    </div>
  );
}

/** 聚焦当前页面里第一个搜索框。 */
function focusSearch(): void {
  const input = document.querySelector<HTMLInputElement>('.content input[type="search"]');
  input?.focus();
  input?.select();
}
