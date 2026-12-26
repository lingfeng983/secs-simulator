// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionApi } from './sessions';

/**
 * 会话域端点的两个要害：
 *
 * <ul>
 *   <li><b>压测的取消信号必须真的传到 fetch</b>：面板卸载、用户点取消时，
 *       那条 POST 还挂着的话后端会一直跑下去。</li>
 *   <li><b>失败的形状要统一</b>：界面上一处按 {@code (error as {status}).status}
 *       判断"这个会话已有压测在跑"，另一处直接读 message——两种形状混着来，
 *       迟早有一处拿不到状态码。</li>
 * </ul>
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 一个永远不返回的 fetch：只在信号中止时以 reason 拒绝。 */
function hangingFetch(): ReturnType<typeof vi.fn> {
  return vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal === undefined || signal === null) {
      return;
    }
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
}

describe('sessionApi.batchDevices', () => {
  it('一次请求带上动作、目标与同步参数', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({
      ok: true,
      action: 'sync-config',
      succeeded: 1,
      failed: 0,
      results: [{ device: 'b', ok: true, status: 200, error: '' }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    const outcome = await sessionApi.batchDevices('sync-config', ['b'], {
      source: 'a',
      portBase: 5200,
      deviceIdBase: 3,
    });

    const url = String(fakeFetch.mock.calls[0]?.[0]);
    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(url).toContain('/api/v2/devices/batch');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'sync-config',
      devices: ['b'],
      source: 'a',
      portBase: 5200,
      deviceIdBase: 3,
    });
    expect(outcome.succeeded).toBe(1);
    expect(outcome.results[0]).toMatchObject({ device: 'b', ok: true });
  });

  it('不带可选参数时不塞空字段：生命周期动作的请求体保持最小', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({
      ok: true, action: 'stop', succeeded: 2, failed: 0, results: [],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await sessionApi.batchDevices('stop', ['a', 'b']);

    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ action: 'stop', devices: ['a', 'b'] });
  });

  it('失败（400）保留状态码与错误码', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: 'bad-devices' }),
      { status: 400 },
    )));

    const error = await sessionApi.batchDevices('start', []).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'ApiError', status: 400 });
  });
});

describe('sessionApi.burst', () => {
  it('把调用方的 AbortSignal 交给 fetch：取消真的能中断这条请求', async () => {
    const controller = new AbortController();
    const fakeFetch = hangingFetch();
    vi.stubGlobal('fetch', fakeFetch);

    const pending = sessionApi.burst('S1', { kind: 'ceid', ceid: 2001, count: 10 }, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal?.aborted).toBe(true);
  });

  it('不给信号时请求照样挂着超时兜底（不会永远挂着）', async () => {
    const fakeFetch = hangingFetch();
    vi.stubGlobal('fetch', fakeFetch);

    void sessionApi.burst('S1', { kind: 'ceid', ceid: 2001, count: 10 }).catch(() => undefined);

    /* 请求已经发出：信号是有的（超时信号），不是"裸奔" */
    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeDefined();
    expect(init.signal?.aborted).toBe(false);
  });

  it('受理成功时返回的是受理包络（不是最终统计）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: true, accepted: true, running: true, count: 10, sent: 0, failed: 0 }),
      { status: 202 },
    )));

    const accepted = await sessionApi.burst('S1', { kind: 'ceid', ceid: 2001, count: 10 });

    expect(accepted).toMatchObject({ ok: true, accepted: true, running: true, count: 10 });
  });

  it('409（已有压测在跑）保留状态码：界面靠它判断"接着轮询那一轮"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: 'burst-running' }),
      { status: 409 },
    )));

    const error = await sessionApi.burst('S1', { kind: 'ceid', ceid: 2001, count: 10 }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'ApiError', status: 409 });
    expect((error as { status?: number }).status).toBe(409);
  });
});

describe('sessionApi 的失败形状', () => {
  it('sendSml 失败也是 ApiError（带状态码），不是裸 Error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: 'no-peer' }),
      { status: 409 },
    )));

    const error = await sessionApi.sendSml('S1', 'S1F1\nW\n').catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'ApiError', status: 409, code: 'no-peer' });
  });

  it('sendSml 返回的不是 JSON 时也是 ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));

    await expect(sessionApi.sendSml('S1', 'S1F1\nW\n')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'bad-json',
    });
  });

  it('bulkSessions 失败也是 ApiError（带状态码）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: 'bad-request' }),
      { status: 400 },
    )));

    await expect(sessionApi.bulkSessions({
      config: 'a.json', count: 2, portBase: 5000, deviceIdBase: 0,
    })).rejects.toMatchObject({ name: 'ApiError', status: 400, code: 'bad-request' });
  });

  it('bulkSessions 的 207（多状态）当结果返回', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ created: [{ id: 'a' }], failed: [{ index: 1, error: 'x' }] }),
      { status: 207 },
    )));

    await expect(sessionApi.bulkSessions({
      config: 'a.json', count: 2, portBase: 5000, deviceIdBase: 0,
    })).resolves.toMatchObject({ created: [{ id: 'a' }] });
  });
});

describe('sessionApi 编辑占用', () => {
  it('清单读回数组；声明与撤销各走各的方法与路径', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(
      JSON.stringify({ items: [{ device: 'demo-etch', actor: '张三', since: 1, expiresAt: 2 }] }),
      { status: 200 },
    ));
    vi.stubGlobal('fetch', fakeFetch);

    const items = await sessionApi.editingList();
    await sessionApi.claimEditing('demo-etch.json');
    await sessionApi.releaseEditing('demo-etch.json');

    expect(items).toHaveLength(1);
    expect(String(fakeFetch.mock.calls[0]?.[0])).toContain('/api/v2/devices/editing');
    expect(String(fakeFetch.mock.calls[1]?.[0])).toContain('/api/v2/devices/demo-etch.json/editing');
    expect((fakeFetch.mock.calls[1]?.[1] as RequestInit).method).toBe('POST');
    expect((fakeFetch.mock.calls[2]?.[1] as RequestInit).method).toBe('DELETE');
  });

  it('清单缺 items 时回空数组，不让 undefined 流到界面', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));

    await expect(sessionApi.editingList()).resolves.toEqual([]);
  });
});
