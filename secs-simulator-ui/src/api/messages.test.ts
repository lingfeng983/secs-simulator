// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageApi } from './messages';

/**
 * 观测域端点。
 *
 * <p>重点是 SSE 票据：以前这里是 {@code body.ticket}，字段缺失就是 undefined，
 * 界面拿它拼出 {@code ?ticket=undefined} 的地址，然后一直重连到底。
 * 缺字段必须在 API 边界就炸掉。</p>
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('messageApi.ticket', () => {
  it('正常取票', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ticket":"t-1"}', { status: 200 })));

    await expect(messageApi.ticket()).resolves.toBe('t-1');
  });

  it('响应里没有票据就抛错，不返回 undefined', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200 })));

    const error = await messageApi.ticket().catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'ApiError', code: 'missing-field' });
    expect((error as Error).message).toContain('SSE 票据');
  });

  it('票据是空串也算缺（拼出来的地址一样是废的）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ticket":""}', { status: 200 })));

    await expect(messageApi.ticket()).rejects.toMatchObject({ name: 'ApiError' });
  });

  it('票据不是字符串（类型不对）也当缺', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ticket":123}', { status: 200 })));

    await expect(messageApi.ticket()).rejects.toMatchObject({ name: 'ApiError' });
  });
});
