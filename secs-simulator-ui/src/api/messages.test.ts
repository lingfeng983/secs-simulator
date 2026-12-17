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

describe('messageApi.messages', () => {
  it('按主机 / 视角 / 磁盘历史拼查询串，并带回游标字段', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({
        messages: [{
          sessionId: '', hostId: 'host-1', perspective: 'host', direction: 'in',
          stream: 1, function: 1, wbit: false, body: '', at: 10,
        }],
        total: 1,
        limit: 2,
        truncated: true,
        source: 'file',
        hasMore: true,
        nextBefore: 10,
        nextSeq: 3,
      }), { status: 200 });
    }));

    const page = await messageApi.messages('', '', 2, {
      host: 'host-1',
      perspective: 'host',
      history: true,
      before: 99,
      beforeSeq: 7,
      stream: 1,
      function: 2,
    });

    const query = new URLSearchParams(urls[0].split('?')[1]);
    expect(query.get('limit')).toBe('2');
    expect(query.get('session')).toBeNull();
    expect(query.get('host')).toBe('host-1');
    expect(query.get('perspective')).toBe('host');
    expect(query.get('history')).toBe('1');
    expect(query.get('before')).toBe('99');
    expect(query.get('beforeSeq')).toBe('7');
    expect(query.get('stream')).toBe('1');
    expect(query.get('function')).toBe('2');
    expect(page).toMatchObject({
      source: 'file',
      hasMore: true,
      nextBefore: 10,
      nextSeq: 3,
      total: 1,
      limit: 2,
      truncated: true,
    });
    expect(page.messages).toHaveLength(1);
  });

  it('普通查询不写 history / perspective，缺字段按内存环兜底', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    }));

    const page = await messageApi.messages('dev-1', 'in', 5);

    const query = new URLSearchParams(urls[0].split('?')[1]);
    expect(query.get('session')).toBe('dev-1');
    expect(query.get('direction')).toBe('in');
    expect(query.get('history')).toBeNull();
    expect(query.get('perspective')).toBeNull();
    expect(query.get('host')).toBeNull();
    expect(query.get('beforeSeq')).toBeNull();
    expect(page).toMatchObject({
      messages: [],
      total: 0,
      limit: 5,
      truncated: false,
      source: 'memory',
      hasMore: false,
      nextBefore: 0,
      nextSeq: 0,
    });
  });
});
