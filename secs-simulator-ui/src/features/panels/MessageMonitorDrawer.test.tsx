// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { MessageMonitorDrawer, type MonitorScope, type MonitorTarget } from './MessageMonitorDrawer';
import { formatClock } from '../../shared/lib/format';
import type { WireMessage } from '../../api';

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
