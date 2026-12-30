/**
 * 设备/主机详情共用的「两段式」骨架（设计 §3.4.1 同构对照表）：
 * 一条操作栏（配置/运行切换 + 动作）+ 子页签。
 * 两个域共用版式与交互语言，数据与路由完全独立（同构但不相交）。
 *
 * <p>页面不再有"实例头"：设备名与主机名在页签、侧栏里已经写着，
 * 状态在各自的清单页里看——详情页从操作栏直接开始。</p>
 */

import { useRef, type KeyboardEvent } from 'react';
import { Icon } from './Icon';

/**
 * 页签与面板的 id 规则。
 *
 * <p>ARIA 的 tabs 模式要求页签用 {@code aria-controls} 指向它控制的面板，
 * 面板用 {@code aria-labelledby} 指回当前页签。两侧的 id 必须成对，
 * 所以规则写在这里，页面与组件都用同一套算法。</p>
 */
export function zoneTabId(panelId: string, zone: string): string {
  return `${panelId}-zone-${zone}`;
}

export function subTabId(panelId: string, pageId: string): string {
  return `${panelId}-tab-${pageId}`;
}

/**
 * 在一排页签里按方向键换页（ARIA tabs 的键盘约定：左右方向键切换，
 * Home/End 跳到头尾）。
 *
 * <p>焦点跟着高亮走（roving tabindex 的等价做法：这里所有页签都渲染在 DOM 里，
 * 直接 focus 到目标按钮即可，不必等状态更新后的重渲染）。</p>
 */
function moveTab(
  event: KeyboardEvent<HTMLElement>,
  count: number,
  current: number,
  select: (index: number) => void,
  focus: (index: number) => void,
): void {
  let next = -1;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    next = (current + 1) % count;
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    next = (current - 1 + count) % count;
  } else if (event.key === 'Home') {
    next = 0;
  } else if (event.key === 'End') {
    next = count - 1;
  }
  if (next < 0 || count === 0) {
    return;
  }
  event.preventDefault();
  focus(next);
  select(next);
}

/**
 * 紧凑的配置区 / 运行区切换：放在操作栏左侧，一行排完。
 */
export function ZoneSwitch({
  zone,
  onChange,
  configNote,
  runtimeNote,
  panelId,
}: {
  zone: 'config' | 'runtime';
  onChange: (zone: 'config' | 'runtime') => void;
  configNote?: string;
  runtimeNote?: string;
  /** 这一区内容面板的 id：写进 tab 的 aria-controls，页面那边给同一个 id 的 tabpanel。 */
  panelId?: string;
}): JSX.Element {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const zones: ReadonlyArray<'config' | 'runtime'> = ['config', 'runtime'];
  const current = zones.indexOf(zone);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    moveTab(event, zones.length, current, (index) => onChange(zones[index]), (index) => {
      refs.current[zones[index]]?.focus();
    });
  };

  return (
    <div className="zone-switch" role="tablist" aria-label="配置区 / 运行区">
      <button
        type="button"
        role="tab"
        id={panelId === undefined ? undefined : zoneTabId(panelId, 'config')}
        aria-controls={panelId}
        aria-selected={zone === 'config'}
        /* roving tabindex：整组页签在 Tab 序里只占一个停靠点，方向键在组内移动 */
        tabIndex={zone === 'config' ? 0 : -1}
        className={`zone-switch-btn config${zone === 'config' ? ' active' : ''}`}
        onClick={() => onChange('config')}
        onKeyDown={onKeyDown}
        title={configNote ?? '修改实例定义'}
        ref={(element) => {
          refs.current.config = element;
        }}
      >
        <Icon name="zone-config" size={14} />
        配置区
      </button>
      <button
        type="button"
        role="tab"
        id={panelId === undefined ? undefined : zoneTabId(panelId, 'runtime')}
        aria-controls={panelId}
        aria-selected={zone === 'runtime'}
        tabIndex={zone === 'runtime' ? 0 : -1}
        className={`zone-switch-btn runtime${zone === 'runtime' ? ' active' : ''}`}
        onClick={() => onChange('runtime')}
        onKeyDown={onKeyDown}
        title={runtimeNote ?? '查看与操作当前运行'}
        ref={(element) => {
          refs.current.runtime = element;
        }}
      >
        <Icon name="zone-runtime" size={14} />
        运行区
      </button>
    </div>
  );
}

/**
 * 实例端点小标签：`地址:端口 | DeviceID`。
 *
 * <p>主机看「目标」（它连向哪里），设备看「监听」（它在哪里等）。
 * 端口未知时只显示地址，别把 `:null` 摆在脸上。</p>
 */
export function EndpointTag({
  label,
  host,
  port,
  deviceId,
  hint,
}: {
  label: string;
  host: string;
  port: number | null;
  deviceId: number | null;
  hint?: string;
}): JSX.Element {
  return (
    <span className={`endpoint-tag${port === null ? ' pending' : ''}`} title={hint ?? `${label}地址：host:port，以及 Device ID`}>
      <span className="endpoint-tag-label">{label}</span>
      <span className="mono">
        {host}
        {port === null ? '' : `:${port}`}
        {deviceId === null ? '' : ` · Device ID ${deviceId}`}
      </span>
    </span>
  );
}

/** 两段式内部的子页签。 */
export function SubTabs({
  pages,
  active,
  onSelect,
  panelId,
}: {
  pages: ReadonlyArray<{ id: string; label: string; note?: string; dirty?: boolean }>;
  active: string;
  onSelect: (page: string) => void;
  /** 子页内容面板的 id：页签的 aria-controls 与面板的 aria-labelledby 都靠它配对。 */
  panelId?: string;
}): JSX.Element {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const current = pages.findIndex((page) => page.id === active);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    moveTab(event, pages.length, current < 0 ? 0 : current, (index) => onSelect(pages[index].id), (index) => {
      refs.current[pages[index].id]?.focus();
    });
  };

  return (
    <div className="subtabs" role="tablist" aria-label="子页">
      {pages.map((page) => (
        <button
          key={page.id}
          type="button"
          role="tab"
          id={panelId === undefined ? undefined : subTabId(panelId, page.id)}
          aria-controls={panelId}
          aria-selected={active === page.id}
          /* roving tabindex：整组页签在 Tab 序里只占一个停靠点 */
          tabIndex={active === page.id ? 0 : -1}
          className={`subtab${active === page.id ? ' active' : ''}`}
          title={page.dirty === true ? `${page.note ?? ''}（本页有未保存改动）`.trim() : page.note}
          onClick={() => onSelect(page.id)}
          onKeyDown={onKeyDown}
          ref={(element) => {
            refs.current[page.id] = element;
          }}
        >
          {page.label}
          {page.dirty === true && (
            <span className="subtab-dot" role="img" aria-label="本页有未保存改动" />
          )}
        </button>
      ))}
    </div>
  );
}
