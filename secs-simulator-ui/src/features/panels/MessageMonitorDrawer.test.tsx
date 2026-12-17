// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { MessageMonitorDrawer, type MonitorScope, type MonitorTarget } from './MessageMonitorDrawer';
import { formatClock } from '../../shared/lib/format';
import type { MessageHistoryPageQuery, MessagePage, WireMessage } from '../../api';

/**
 * 消息监控抽屉：展开的那一行必须始终是同一条报文。
 *
 * <p>以前行的标识是"列表里的第几行"：新报文一到，所有行的下标都错位，
 * 已经展开的那一行就跳到别的报文上——用户以为还在读刚才那条，其实在读另一条。</p>
 */

const SCOPE: MonitorScope = { kind: 'none', id: '' };
const TARGETS: readonly MonitorTarget[] = [];

function message(at: number, body: string, seq?: number): WireMessage {
  return {
    ...(seq === undefined ? {} : { seq }),
    sessionId: 'dev-1',
    direction: 'out',
    stream: 1,
    function: 1,
    wbit: false,
    body,
    at,
  };
}

/** 收起来的一行只显示报文头（时间/方向/SxFy），报文体要展开才在——
 *  所以按时间找行，不按报文体找。 */
function rowOf(at: number): HTMLElement {
  const row = Array.from(document.querySelectorAll<HTMLElement>('.mm-row'))
    .find((item) => item.textContent?.includes(formatClock(at)) ?? false);
  if (row === undefined) {
    throw new Error(`找不到时间为 ${formatClock(at)} 的行`);
  }
  return row;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanupComponents();
  window.localStorage.clear();
});

describe('MessageMonitorDrawer 展开行', () => {
  it('新报文到达时，已经展开的那一行还是原来那条', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const first = message(now - 30000, 'FIRST-BODY');
    const second = message(now - 20000, 'SECOND-BODY');

    const { rerender } = renderComponent(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[first, second]}
        scope={SCOPE}
        targets={TARGETS}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
      />,
    );

    /* 展开 FIRST（列表按时间倒序，FIRST 在最后一行） */
    await user.click(rowOf(first.at));
    expect(rowOf(first.at).getAttribute('aria-expanded')).toBe('true');
    expect(rowOf(first.at).querySelector('.mm-body')?.textContent).toBe('FIRST-BODY');

    /* 新报文到达：下标全部错位 */
    const third = message(now - 10000, 'THIRD-BODY');
    rerender(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[first, second, third]}
        scope={SCOPE}
        targets={TARGETS}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
      />,
    );

    /* 还是 FIRST 展开着，报文体没跑到别的报文上 */
    expect(rowOf(first.at).getAttribute('aria-expanded')).toBe('true');
    expect(rowOf(first.at).querySelector('.mm-body')?.textContent).toBe('FIRST-BODY');
    /* 新来的那一条是收着的 */
    expect(rowOf(third.at).getAttribute('aria-expanded')).toBe('false');
    expect(rowOf(second.at).getAttribute('aria-expanded')).toBe('false');
  });

  it('带 seq 的报文按 seq 认行：新的来了也不串', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const first = message(now - 30000, 'FIRST-BODY', 11);
    const second = message(now - 20000, 'SECOND-BODY', 12);

    const { rerender } = renderComponent(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[first, second]}
        scope={SCOPE}
        targets={TARGETS}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
      />,
    );

    await user.click(rowOf(first.at));
    expect(rowOf(first.at).getAttribute('aria-expanded')).toBe('true');

    const third = message(now - 10000, 'THIRD-BODY', 13);
    rerender(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[first, second, third]}
        scope={SCOPE}
        targets={TARGETS}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
      />,
    );

    expect(rowOf(first.at).getAttribute('aria-expanded')).toBe('true');
    expect(rowOf(first.at).querySelector('.mm-body')?.textContent).toBe('FIRST-BODY');
  });
});

/** 构造一页磁盘历史响应。 */
function historyPage(messages: WireMessage[], hasMore: boolean): MessagePage {
  const oldest = messages[0];
  return {
    messages,
    total: messages.length,
    limit: 200,
    truncated: hasMore,
    source: 'file',
    hasMore,
    nextBefore: oldest === undefined ? 0 : oldest.at,
    nextSeq: oldest === undefined ? 0 : (oldest.seq ?? 0),
  };
}

describe('MessageMonitorDrawer 磁盘历史', () => {
  it('选中设备后按对象翻磁盘日志，能显示内存缓冲与时间窗之外的旧报文', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const live = message(now - 10_000, 'LIVE-BODY', 101);
    const target: MonitorTarget = { kind: 'device', id: 'dev-1', label: '设备一' };
    /* 3 小时前的旧报文：在内存缓冲与 60 分钟时间窗之外，只有磁盘历史才看得到 */
    const older: WireMessage = {
      ...message(now - 3 * 60 * 60_000, 'OLDER-BODY', 7),
      direction: 'in',
    };
    const calls: Array<{ target: MonitorTarget; query: MessageHistoryPageQuery }> = [];
    const onLoadHistory = vi.fn(async (picked: MonitorTarget, query: MessageHistoryPageQuery) => {
      calls.push({ target: picked, query });
      if (calls.length === 1) {
        return historyPage([older], true);
      }
      return historyPage([], false);
    });

    renderComponent(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[live]}
        scope={{ kind: 'device', id: 'dev-1' }}
        targets={[target]}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
        onLoadHistory={onLoadHistory}
      />,
    );

    /* 未加载历史前只有实时那条 */
    expect(document.querySelectorAll('.mm-row')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '加载更早日志' }));
    expect(calls).toHaveLength(1);
    expect(calls[0].target).toEqual(target);
    /* 游标从画面里最旧的一条往前接（设备视角、未选方向） */
    expect(calls[0].query.before).toBe(live.at);
    expect(calls[0].query.beforeSeq).toBe(101);
    expect(calls[0].query.direction).toBeUndefined();
    expect(calls[0].query.limit).toBe(200);

    /* 旧报文进入列表（展开看得到报文体），统计里给出磁盘历史条数 */
    const olderRow = rowOf(older.at);
    await user.click(olderRow);
    expect(rowOf(older.at).querySelector('.mm-body')?.textContent).toBe('OLDER-BODY');
    expect(screen.getByText('磁盘历史 1')).toBeTruthy();

    /* 再点一次：游标推进到本页最旧那条，翻不到更多后按钮变「已到最早」并禁用 */
    await user.click(screen.getByRole('button', { name: '加载更早日志' }));
    expect(calls).toHaveLength(2);
    expect(calls[1].query.before).toBe(older.at);
    expect(calls[1].query.beforeSeq).toBe(7);
    const done = screen.getByRole('button', { name: '已到最早' }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
  });

  it('主机视角下「发送」按主机侧方向翻日志（与设备方向相反）', async () => {
    const user = userEvent.setup();
    const target: MonitorTarget = { kind: 'host', id: 'host-9', label: '主机一' };
    const onLoadHistory = vi.fn(async () => historyPage([], false));

    renderComponent(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[]}
        scope={{ kind: 'host', id: 'host-9' }}
        targets={[target]}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
        onLoadHistory={onLoadHistory}
      />,
    );

    await user.selectOptions(screen.getByLabelText('按方向过滤'), 'sent');
    await user.click(screen.getByRole('button', { name: '加载更早日志' }));
    expect(onLoadHistory).toHaveBeenCalledTimes(1);
    expect((onLoadHistory.mock.calls[0] as unknown as [MonitorTarget, MessageHistoryPageQuery])[1].direction).toBe('in');

    /* 换成「接收」：主机视角下收到 = 主机文件里的 out */
    await user.selectOptions(screen.getByLabelText('按方向过滤'), 'recv');
    await user.click(screen.getByRole('button', { name: '加载更早日志' }));
    expect(onLoadHistory).toHaveBeenCalledTimes(2);
    expect((onLoadHistory.mock.calls[1] as unknown as [MonitorTarget, MessageHistoryPageQuery])[1].direction).toBe('out');
  });

  it('切换查看对象时清空已加载的磁盘历史', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const device: MonitorTarget = { kind: 'device', id: 'dev-1', label: '设备一' };
    const host: MonitorTarget = { kind: 'host', id: 'host-9', label: '主机一' };
    const older: WireMessage = {
      ...message(now - 3 * 60 * 60_000, 'OLDER-BODY', 7),
      direction: 'in',
    };
    const onLoadHistory = vi.fn(async () => historyPage([older], false));

    renderComponent(
      <MessageMonitorDrawer
        open
        onClose={() => undefined}
        messages={[]}
        scope={{ kind: 'device', id: 'dev-1' }}
        targets={[device, host]}
        windowMin={60}
        width={620}
        minWidth={320}
        maxWidth={960}
        onWidthChange={() => undefined}
        onLoadHistory={onLoadHistory}
      />,
    );

    await user.click(screen.getByRole('button', { name: '加载更早日志' }));
    expect(screen.getByText('磁盘历史 1')).toBeTruthy();

    /* 切到另一台对象：旧页不再留在画面上 */
    await user.selectOptions(screen.getByLabelText('选择要查看的设备或主机'), 'host:host-9');
    expect(screen.queryByText('磁盘历史 1')).toBeNull();
    expect(document.querySelectorAll('.mm-row')).toHaveLength(0);
  });
});
