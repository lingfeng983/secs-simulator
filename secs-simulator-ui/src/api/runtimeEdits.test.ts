// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runtimeEditApi } from './runtimeEdits';

/**
 * 运行时编辑端点：目录走 /runtime/catalog/{kind}，钉值走 /runtime/svids/{id}/pin。
 *
 * <p>URL 拼错在这里就报出来，不用等界面点下去才发现 404。</p>
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeFetch(status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => (
    new Response(JSON.stringify({ ok: true }), { status })
  ));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('runtimeEditApi', () => {
  it('新增/改写/删除目录各自的路径与方法', async () => {
    const fetchMock = fakeFetch(201);
    await runtimeEditApi.addCatalogEntry('dev 1', 'ceid', { id: 1001, slot: 'STATUS', reports: [] });
    await runtimeEditApi.updateCatalogEntry('dev 1', 'ceid', 1001, { id: 1001, slot: 'STATUS', reports: [] });
    await runtimeEditApi.removeCatalogEntry('dev 1', 'ceid', 1001);

    const calls = fetchMock.mock.calls.map((call: unknown[]) => ({
      url: String(call[0]),
      method: (call[1] as RequestInit).method,
    }));
    expect(calls).toEqual([
      { url: expect.stringContaining('/api/v2/devices/dev%201/runtime/catalog/ceid'), method: 'POST' },
      { url: expect.stringContaining('/api/v2/devices/dev%201/runtime/catalog/ceid/1001'), method: 'PUT' },
      { url: expect.stringContaining('/api/v2/devices/dev%201/runtime/catalog/ceid/1001'), method: 'DELETE' },
    ]);
  });

  it('钉值带 value，取消用 DELETE', async () => {
    const fetchMock = fakeFetch(200);
    expect(await runtimeEditApi.pinSvidValue('dev-1', 3001, 12.5)).toBe(200);
    expect(await runtimeEditApi.unpinSvidValue('dev-1', 3001)).toBe(200);

    const [pin, unpin] = fetchMock.mock.calls;
    expect(String(pin[0])).toContain('/api/v2/devices/dev-1/runtime/svids/3001/pin');
    expect((pin[1] as RequestInit).method).toBe('PUT');
    expect(JSON.parse(String((pin[1] as RequestInit).body))).toEqual({ value: 12.5 });
    expect((unpin[1] as RequestInit).method).toBe('DELETE');
  });

  it('后端拒绝时返回它的状态码（由界面翻译成人话）', async () => {
    fakeFetch(409);
    expect(await runtimeEditApi.addCatalogEntry('dev-1', 'svid', {
      id: 3001, slot: 'TEMP', type: 'F4',
    })).toBe(409);
  });
});
