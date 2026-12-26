import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, readActor, readJson, readJsonAllow, request, requireText, saveActor, setRuntimeApiFailure } from './base';

/**
 * 请求封装的单测。
 *
 * <p>只测最容易回归的契约：超时会被转成可读的 ApiError；
 * 内部工具直连访问，请求不再携带任何凭据头。</p>
 */
describe('request', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('超时抛 ApiError(timeout)，且不会自己弹提示', async () => {
    /* 模拟浏览器：fetch 在 signal abort 时以 reason 拒绝 */
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal === undefined || signal === null) {
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason));
      })),
    );

    await expect(request('http://example.test/slow', {}, 20)).rejects.toMatchObject({
      name: 'ApiError',
      status: 408,
      code: 'timeout',
    });
  });

  it('直连访问：请求不带 Authorization', async () => {
    const fakeFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await request('http://example.test/health', { signal: new AbortController().signal });

    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
  });

  it('调用方自带的 signal 与超时并存：取消仍然生效，超时也没被顶掉', async () => {
    const controller = new AbortController();
    const fakeFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await request('http://example.test/health', { signal: controller.signal });

    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    /* 传下去的是"调用方信号 + 超时"的合成信号，不是调用方那一个 */
    expect(init.signal).not.toBe(controller.signal);
    expect(init.signal?.aborted).toBe(false);

    /* 调用方取消：合成信号跟着取消 */
    controller.abort();
    expect(init.signal?.aborted).toBe(true);
  });

  it('调用方自带 signal 时超时照样生效（不会被整个顶掉）', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal === undefined || signal === null) {
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason));
      })),
    );

    /* 调用方没有取消：只有超时能救场 */
    await expect(request('http://example.test/slow', { signal: controller.signal }, 20)).rejects.toMatchObject({
      name: 'ApiError',
      status: 408,
      code: 'timeout',
    });
  });

  it('调用方取消时保留 AbortError：界面靠这个名字区分"用户取消"与"失败"', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason));
      })),
    );

    const pending = request('http://example.test/slow', { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('网络错误也归一成 ApiError（界面各处都按 status/code 取值）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    await expect(request('http://example.test/health')).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'network-error',
    });
  });

  it('ApiError 保留后端错误码', () => {
    const error = new ApiError(403, 'forbidden', '403 forbidden');
    expect(error.status).toBe(403);
    expect(error.code).toBe('forbidden');
    expect(error.message).toContain('forbidden');
  });
});

/**
 * 署名：声明的名字随每条请求带过去（写进操作记录），没声明就不带。
 *
 * <p>名字只是给人看的标记，不带权限（ADR-0023）；这里锁住的是"带了没有、怎么编码"，
 * 免得哪天改了请求封装把这条头悄悄弄丢。</p>
 */
describe('署名', () => {
  afterEach(() => {
    saveActor('');
    vi.unstubAllGlobals();
  });

  it('没署名时不带声明头', async () => {
    const fakeFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await request('http://example.test/health');

    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has('X-Secs-Actor')).toBe(false);
  });

  it('署名后每条请求都带上，中文先百分号编码', async () => {
    saveActor('  张 工  ');
    const fakeFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await request('http://example.test/health');

    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get('X-Secs-Actor')).toBe(encodeURIComponent('张 工'));
  });

  it('调用方自己带的头不被覆盖', async () => {
    saveActor('张三');
    const fakeFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await request('http://example.test/health', { headers: { 'X-Secs-Actor': 'other' } });

    const init = fakeFetch.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get('X-Secs-Actor')).toBe('other');
  });

  it('名字截断到 40 字符，清除后读回空串', () => {
    saveActor('x'.repeat(60));
    expect(readActor()).toBe('x'.repeat(40));
    saveActor('');
    expect(readActor()).toBe('');
  });
});

/**
 * 桌面壳里后端没起来时的两种失败形态。
 *
 * <p>壳内页面的"同源"是壳自带的静态资源：本机后端没起时 /api/* 会落到 index.html，
 * 于是以前只能看到"200 返回的不是 JSON"。这里锁住修好之后的行为：
 * 请求就地带着真正原因失败，且 HTML 兜底页要翻译成人话。</p>
 */
describe('后端不可用', () => {
  afterEach(() => {
    setRuntimeApiFailure(null);
    vi.unstubAllGlobals();
  });

  it('壳内后端未就绪时请求直接失败，不打同源静态页', async () => {
    const fakeFetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);
    setRuntimeApiFailure('本机后端没有启动');

    await expect(request('http://example.test/api/v1/health')).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'backend-unavailable',
      message: '本机后端没有启动',
    });
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it('200 但回的是网页时，提示说清"拿到的是网页"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<!DOCTYPE html><html><head></head></html>', { status: 200 })),
    );

    await expect(readJson(await request('http://example.test/api/v1/health'))).rejects.toMatchObject({
      code: 'bad-json',
      message: expect.stringContaining('网页'),
    });
  });
});

/**
 * 错误归一化：所有端点的失败都得是同一种形状（ApiError），
 * 否则界面上一处按 status 判断、另一处按 message 判断，行为就拧了。
 */
describe('响应解析', () => {
  it('非 2xx 一律是带状态码的 ApiError', async () => {
    const response = new Response('{"ok":false,"error":"not-found"}', { status: 404 });

    await expect(readJson(response)).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      code: 'not-found',
    });
  });

  it('readJsonAllow：白名单里的状态码照样当成功解析', async () => {
    const response = new Response('{"created":[],"conflicts":["a.json"]}', { status: 409 });

    await expect(readJsonAllow<{ created: string[] }>(response, [409])).resolves.toEqual({
      created: [],
      conflicts: ['a.json'],
    });
  });

  it('readJsonAllow：不在白名单里的状态码仍然是 ApiError', async () => {
    const response = new Response('{"ok":false,"error":"boom"}', { status: 500 });

    await expect(readJsonAllow(response, [409])).rejects.toMatchObject({
      name: 'ApiError',
      status: 500,
      code: 'boom',
    });
  });

  it('requireText：必填字段缺失就抛错，不让 undefined 流下去', () => {
    expect(() => requireText('t1', 'SSE 票据')).not.toThrow();
    expect(() => requireText(undefined, 'SSE 票据')).toThrowError(ApiError);
    expect(() => requireText('', 'SSE 票据')).toThrowError(ApiError);
    expect(() => requireText(123, 'SSE 票据')).toThrowError(ApiError);
  });

  it('requireText：缺字段时带上可读的原因与错误码', () => {
    let caught: unknown = null;
    try {
      requireText(undefined, '主机实例 id', 200);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: 'ApiError', status: 200, code: 'missing-field' });
    expect((caught as Error).message).toContain('主机实例 id');
  });
});
