// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackend } from './useBackend';
import { actSync, flush, renderHook } from '../test/renderHook';
import type { Notifier } from './useToasts';
import type { ApiClient } from '../api';

/**
 * 轮询调度的行为测试。
 *
 * <p>调度器只有一个，但它服务五类资源：会话、明细、审计、配置、总览。
 * 三件事最容易出错：换设备时不该把五类资源全部重拉一遍；
 * 同一类资源不该同时挂两条请求；会话清单读失败要有人说话。</p>
 */

interface FakeOptions {
  /** 让 sessions() 永远不返回（模拟慢后端）。 */
  sessionsPending?: boolean;
  /** 让 sessions() 直接失败。 */
  sessionsError?: Error;
}

interface FakeClient {
  client: ApiClient;
  calls: {
    health: ReturnType<typeof vi.fn>;
    sessions: ReturnType<typeof vi.fn>;
    catalog: ReturnType<typeof vi.fn>;
    events: ReturnType<typeof vi.fn>;
    audit: ReturnType<typeof vi.fn>;
    configs: ReturnType<typeof vi.fn>;
    overview: ReturnType<typeof vi.fn>;
  };
}

const SESSION_LIST = [
  { id: 'S1', state: 'OPEN', device: 'D1', units: 1, lastError: '', counters: {} },
  { id: 'S2', state: 'OPEN', device: 'D2', units: 1, lastError: '', counters: {} },
];

function fakeClient(options: FakeOptions = {}): FakeClient {
  const calls = {
    health: vi.fn(async () => ({ ok: true, version: '3', mode: 'local' })),
    sessions: vi.fn(async () => {
      if (options.sessionsError !== undefined) {
        throw options.sessionsError;
      }
      if (options.sessionsPending === true) {
        /* 永远不回来：模拟后端卡住 */
        await new Promise<never>(() => undefined);
      }
      return SESSION_LIST;
    }),
    catalog: vi.fn(async () => ({ ceids: [], reports: [], svids: [] })),
    events: vi.fn(async () => []),
    audit: vi.fn(async () => []),
    configs: vi.fn(async () => []),
    overview: vi.fn(async () => []),
  };
  const client = {
    health: calls.health,
    sessions: calls.sessions,
    catalog: calls.catalog,
    events: calls.events,
    audit: calls.audit,
    configs: calls.configs,
    overview: calls.overview,
    logLevel: vi.fn(async () => 'info'),
    setLogLevel: vi.fn(async () => true),
  } as unknown as ApiClient;
  return { client, calls };
}

function fakeNotifier(): Notifier {
  return {
    toasts: [],
    notify: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    dismiss: vi.fn(),
    dismissAll: vi.fn(),
  };
}

/** 把某个资源的所有调用记录清零（换设备前后对比用）。 */
function clearCalls(calls: FakeClient['calls']): void {
  calls.health.mockClear();
  calls.sessions.mockClear();
  calls.catalog.mockClear();
  calls.events.mockClear();
  calls.audit.mockClear();
  calls.configs.mockClear();
  calls.overview.mockClear();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useBackend · 换设备不重拉一遍', () => {
  it('切会话只补明细：会话/审计/配置/总览都不动', async () => {
    const { client, calls } = fakeClient();
    const hook = renderHook(() => useBackend(client, fakeNotifier()));
    await flush();

    /* 首屏那一轮先过去 */
    expect(calls.sessions).toHaveBeenCalled();
    clearCalls(calls);

    actSync(() => {
      hook.result.current.setActiveSession('S2');
    });
    await flush();

    /* 明细跟着新设备走 */
    expect(calls.catalog).toHaveBeenCalledWith('S2');
    expect(calls.events).toHaveBeenCalledWith('S2');
    /* 其余四类不受影响 */
    expect(calls.sessions).not.toHaveBeenCalled();
    expect(calls.health).not.toHaveBeenCalled();
    expect(calls.audit).not.toHaveBeenCalled();
    expect(calls.configs).not.toHaveBeenCalled();
    expect(calls.overview).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('切会话不会把调度器整个重建（定时器不重开）', async () => {
    const { client, calls } = fakeClient();
    const hook = renderHook(() => useBackend(client, fakeNotifier()));
    await flush();
    clearCalls(calls);

    actSync(() => {
      hook.result.current.setActiveSession('S2');
    });
    await flush();

    /* 3 秒内什么都不该被"换设备"带出来：会话清单的节奏是 10 秒
       （由 SSE 通知即时刷新，轮询只是兜底），审计/配置是 5 秒。
       如果调度器跟着换设备重建，due 会被清零，这里立刻就会看到请求。 */
    actSync(() => {
      vi.advanceTimersByTime(3000);
    });
    await flush();

    expect(calls.sessions).not.toHaveBeenCalled();
    /* 审计/配置是 5 秒一轮，还没到点：说明没有被换设备带出来 */
    expect(calls.audit).not.toHaveBeenCalled();
    expect(calls.configs).not.toHaveBeenCalled();
    hook.unmount();
  });
});

describe('useBackend · 同一资源不叠请求', () => {
  it('慢的会话请求还在路上时，后续节奏点不再发第二条', async () => {
    const { client, calls } = fakeClient({ sessionsPending: true });
    const hook = renderHook(() => useBackend(client, fakeNotifier()));
    await flush();

    expect(calls.sessions).toHaveBeenCalledTimes(1);

    /* 再过 25 秒（10 秒一轮）：上一次还没回来，不该再叠一条 */
    actSync(() => {
      vi.advanceTimersByTime(25_000);
    });
    await flush();

    expect(calls.sessions).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it('请求回来之后节奏照旧', async () => {
    const { client, calls } = fakeClient();
    const hook = renderHook(() => useBackend(client, fakeNotifier()));
    await flush();
    expect(calls.sessions).toHaveBeenCalledTimes(1);

    actSync(() => {
      vi.advanceTimersByTime(10_500);
    });
    await flush();

    expect(calls.sessions).toHaveBeenCalledTimes(2);
    hook.unmount();
  });
});

describe('useBackend · 会话清单失败要说一声', () => {
  it('health 正常但会话清单读失败：sessionsError 有内容', async () => {
    const { client } = fakeClient({ sessionsError: new Error('会话清单读不到') });
    const hook = renderHook(() => useBackend(client, fakeNotifier()));
    await flush();

    expect(hook.result.current.sessionsError).toContain('会话清单读不到');
    /* 后端本身是通的：不能把"后端不可达"也一起报出来 */
    expect(hook.result.current.backendError).toBe('');
    hook.unmount();
  });

  it('会话清单恢复后提示自动撤掉', async () => {
    const { client, calls } = fakeClient();
    const hook = renderHook(() => useBackend(client, fakeNotifier()));
    await flush();
    expect(hook.result.current.sessionsError).toBe('');

    calls.sessions.mockRejectedValueOnce(new Error('会话清单读不到'));
    actSync(() => {
      vi.advanceTimersByTime(10_500);
    });
    await flush();
    expect(hook.result.current.sessionsError).toContain('会话清单读不到');

    actSync(() => {
      vi.advanceTimersByTime(10_500);
    });
    await flush();
    expect(hook.result.current.sessionsError).toBe('');
    hook.unmount();
  });
});
