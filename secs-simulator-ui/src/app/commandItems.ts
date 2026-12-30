import type { CommandItem } from '../shared/lib/command';
import type { Catalog, SessionSummary } from '../api';
import type { ThemePreference } from '../state/usePreferences';
import { DEVICE_STATUS_LABEL, deviceStatus } from '../shared/lib/deviceStatus';
import { hostPhaseLabelFor } from '../state/useHostsV2';
import type { HostV2 } from '../api/hostsV2';
import { NAV_ITEMS } from './layout/navigation';

/** 命令面板需要的最小依赖集（由 App 注入，便于独立测试与阅读）。 */
export interface CommandItemsDeps {
  sessions: readonly SessionSummary[];
  hosts: readonly HostV2[];
  catalog: Catalog | null;
  activeSession: string;
  refreshAll: () => Promise<void>;
  goTo: (id: string) => void;
  resolvedTheme: 'light' | 'dark';
  preferences: {
    theme: ThemePreference;
    density: 'compact' | 'comfortable';
    sidebarCollapsed: boolean;
  };
  update: (patch: {
    theme?: ThemePreference;
    density?: 'compact' | 'comfortable';
    sidebarCollapsed?: boolean;
  }) => void;
  openShortcuts: () => void;
  /** 配置目录里的设备（含未启动的）：纳入可打开命令。 */
  configs?: readonly { name: string }[];
}

/** 一次构建命令面板的全部条目：导航、设备/主机直达、全局动作、目录 SVID。 */
export function buildCommandItems(deps: CommandItemsDeps): CommandItem[] {
  const {
    sessions, hosts, catalog, activeSession, refreshAll, goTo,
    resolvedTheme, preferences, update, openShortcuts, configs = [],
  } = deps;
  const items: CommandItem[] = [];

  for (const tab of NAV_ITEMS) {
    items.push({
      id: `tab:${tab.id}`,
      label: `前往 ${tab.label}`,
      group: '跳转',
      keywords: [tab.id, tab.label],
      run: () => goTo(tab.id),
    });
  }

  for (const session of sessions) {
    items.push({
      id: `device:${session.id}`,
      label: `打开设备 ${session.device}（${session.id}）`,
      group: '设备',
      /* 状态用界面上同一套中文四态（停止 / 启动 / 离线 / 在线）：
         以前这里直接显示后端的 controlState（"ONLINE"），是全应用唯一一处
         冒英文状态的地方，用户在清单里看「在线」、在命令面板里看 "ONLINE"。 */
      hint: `${DEVICE_STATUS_LABEL[deviceStatus(session)]} · 设备`,
      keywords: ['device', session.id, session.device],
      run: () => goTo(`device-open:${session.id}`),
    });
    items.push({
      id: `device-page:${session.id}:config`,
      label: `${session.id} · 配置区`,
      group: '设备',
      keywords: [session.id, 'config'],
      /* 「配置区」就要落到配置区：以前这里复用 `device-open:`（默认落运行区），
         按文案点进来却是运行区，是最容易被当成"页面坏了"的那种错位。 */
      run: () => goTo(`device-zone:${session.id}:config`),
    });
    items.push({
      id: `device-page:${session.id}:runtime`,
      label: `${session.id} · 运行区`,
      group: '设备',
      keywords: [session.id, 'runtime'],
      run: () => goTo(`device-zone:${session.id}:runtime`),
    });
  }

  const listedConfigs = new Set(sessions.map((session) => session.config).filter(Boolean));
  for (const entry of configs) {
    if (listedConfigs.has(entry.name)) {
      continue;
    }
    const stem = entry.name.replace(/\.json$/i, '');
    items.push({
      id: `device:${entry.name}`,
      label: `打开设备 ${stem}`,
      group: '设备',
      hint: '未启动 · 设备',
      keywords: ['device', entry.name, stem, '未启动'],
      run: () => goTo(`device-open:${entry.name}`),
    });
  }

  for (const host of hosts) {
    items.push({
      id: `host:${host.id}`,
      label: `打开主机 ${host.name}（${host.id}）`,
      group: '主机',
      hint: `${hostPhaseLabelFor(host)} · 主机`,
      keywords: ['host', host.id, host.name],
      run: () => goTo(`host-open:${host.id}`),
    });
  }

  items.push(
    {
      id: 'action:refresh',
      label: '刷新全部数据',
      group: '操作',
      hint: 'R',
      run: () => void refreshAll(),
    },
    {
      id: 'action:theme',
      label: '切换主题（浅色 / 深色 / 跟随系统）',
      group: '操作',
      hint: resolvedTheme === 'dark' ? '当前深色' : '当前浅色',
      run: () => {
        const order: ThemePreference[] = ['light', 'dark', 'system'];
        const next = order[(order.indexOf(preferences.theme) + 1) % order.length];
        update({ theme: next });
      },
    },
    {
      id: 'action:density',
      label: '切换表格密度（紧凑 / 宽松）',
      group: '操作',
      hint: preferences.density === 'compact' ? '当前紧凑' : '当前宽松',
      run: () => {
        update({ density: preferences.density === 'compact' ? 'comfortable' : 'compact' });
      },
    },
    {
      id: 'action:sidebar',
      label: '收起 / 展开导航栏',
      group: '操作',
      hint: '[',
      run: () => update({ sidebarCollapsed: !preferences.sidebarCollapsed }),
    },
    {
      id: 'action:shortcuts',
      label: '查看快捷键',
      group: '操作',
      hint: '?',
      run: () => openShortcuts(),
    },
  );

  /* 目录里的 SVID 直接变成命令：不用先找设备再翻目录。
     CEID 那条命令已删：它只把值写进 `backend.ceid`，而那个全局状态在
     事件编排改版后就没有任何界面在读——点了等于什么都没发生。 */
  for (const svid of catalog?.svids ?? []) {
    items.push({
      id: `svid:${svid.svid}`,
      label: `查看 SVID ${svid.svid}${svid.slot ? ` · ${svid.slot}` : ''}`,
      group: '设备目录',
      hint: svid.unit,
      keywords: ['svid', String(svid.svid), svid.slot ?? ''],
      run: () => {
        if (activeSession === '') {
          goTo('workbench');
          return;
        }
        /* 以前落到 `catalog`，映射表把它指到「事件与报告」——SVID 要去变量配置页 */
        goTo(`device-page:${activeSession}:config:svids`);
      },
    });
  }

  return items;
}
