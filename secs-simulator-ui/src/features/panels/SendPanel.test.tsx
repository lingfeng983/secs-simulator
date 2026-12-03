// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { SendPanel } from './SendPanel';
import type { BackendController } from '../../state/useBackend';
import type { PanelBaseProps } from './types';
import type { BurstRequest, BurstResult } from '../../api';

/**
 * 发送面板：两种压测互不取消。
 *
 * <p>以前两轮压测共用一个 AbortController：起一轮就把另一轮静默掐掉，
 * 而 AbortError 那条分支又被吞掉——用户看着另一个按钮从"压测中…"变回原样，
 * 完全不知道刚才那一轮已经没了。</p>
 */

interface BurstCall {
  request: BurstRequest;
  signal: AbortSignal | undefined;
}

const notifier = {
  toasts: [],
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  notify: vi.fn(),
  dismiss: () => undefined,
  dismissAll: () => undefined,
};

function makeBackend(calls: BurstCall[]): BackendController {
  return {
    activeSession: 'dev-1',
    client: {} as never,
    catalog: {
      ceids: [{ ceid: 1001, owner: 'unit-1', slot: 'STATUS', reports: [] }],
      reports: [],
      svids: [],
    },
    /* 压测一直不结束：两轮能同时挂着，才看得出有没有互相取消 */
    burst: vi.fn((_session: string, request: BurstRequest, signal?: AbortSignal) => {
      calls.push({ request, signal });
      return new Promise<BurstResult>(() => undefined);
    }),
  } as unknown as BackendController;
}

function renderSend(calls: BurstCall[]): { container: HTMLElement } {
  const props: PanelBaseProps = {
    backend: makeBackend(calls),
    notifier: notifier as never,
    preferences: {} as never,
    updatePreferences: () => undefined,
    goTo: () => undefined,
  };
  return renderComponent(<SendPanel {...props} />);
}

afterEach(() => {
  cleanupComponents();
});

describe('SendPanel 两种压测', () => {
  it('开始 CEID 压测不会把正在跑的消息压测掐掉', async () => {
    const user = userEvent.setup();
    const calls: BurstCall[] = [];
    const { container } = renderSend(calls);

    /* 第一轮：消息压测 */
    await user.click(screen.getByRole('button', { name: '压测发送' }));
    expect(calls).toHaveLength(1);
    expect(calls[0].request.kind).toBe('message');

    /* 第二轮：CEID 压测（面板里有两个 select，要挑 CEID 那个） */
    const select = Array.from(container.querySelectorAll('select'))
      .find((item) => Array.from(item.options).some((option) => option.value === '1001'));
    expect(select).not.toBeNull();
    await user.selectOptions(select as HTMLSelectElement, '1001');
    await user.click(screen.getByRole('button', { name: '开始压测' }));

    expect(calls).toHaveLength(2);
    expect(calls[1].request.kind).toBe('ceid');

    /* 关键：第一轮没有被取消 */
    expect(calls[0].signal?.aborted).toBe(false);
    expect(calls[1].signal?.aborted).toBe(false);

    /* 而且用户被告知"另一轮还在跑" */
    expect(notifier.info).toHaveBeenCalledWith('消息压测仍在运行', expect.any(String));
  });

  it('被取消的压测会明确告诉用户，不静默吞掉', async () => {
    const user = userEvent.setup();
    const calls: BurstCall[] = [];
    const backend = makeBackend(calls);
    /* 立刻以 AbortError 结束：模拟"这一轮被取消" */
    backend.burst = vi.fn((_session: string, request: BurstRequest, signal?: AbortSignal) => {
      calls.push({ request, signal });
      const error = new Error('aborted');
      error.name = 'AbortError';
      return Promise.reject(error);
    }) as unknown as BackendController['burst'];

    const props: PanelBaseProps = {
      backend,
      notifier: notifier as never,
      preferences: {} as never,
      updatePreferences: () => undefined,
      goTo: () => undefined,
    };
    renderComponent(<SendPanel {...props} />);

    await user.click(screen.getByRole('button', { name: '压测发送' }));

    expect(notifier.info).toHaveBeenCalledWith('压测发送已取消');
    expect(notifier.error).not.toHaveBeenCalled();
  });
});
