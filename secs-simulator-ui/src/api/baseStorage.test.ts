// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiUrl, readApiBase, request, saveApiBase } from './base';

/**
 * localStorage 不可用时的表现。
 *
 * <p>浏览器禁用本地存储时（隐私模式、第三方 iframe、企业策略），
 * 读写都会抛 SecurityError。地址解析在每一条请求前面，一次抛错就是
 * 整页请求带着浏览器错误挂掉——所以这里锁住三件事：
 * 地址解析不炸、请求照发、失败也是 ApiError（不是浏览器的 SecurityError）。</p>
 */

/** 把 localStorage 的读与写都变成"被浏览器策略拒绝"。 */
function breakStorage(): void {
  const denied = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  vi.spyOn(window.localStorage, 'getItem').mockImplementation(denied);
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(denied);
  vi.spyOn(window.localStorage, 'removeItem').mockImplementation(denied);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('localStorage 不可用', () => {
  it('读地址不抛错：退回内存值（同源）', () => {
    breakStorage();

    expect(() => readApiBase()).not.toThrow();
    expect(readApiBase()).toBe('');
  });

  it('apiUrl 不抛错：请求照样能拼出地址', () => {
    breakStorage();

    expect(() => apiUrl('/api/v1/health')).not.toThrow();
    expect(apiUrl('/api/v1/health')).toBe('/api/v1/health');
  });

  it('写地址不抛错：值先记在内存里，本次会话内仍然生效', () => {
    breakStorage();

    expect(() => saveApiBase('http://10.0.0.2:8080/')).not.toThrow();
    expect(readApiBase()).toBe('http://10.0.0.2:8080');
    expect(apiUrl('/api/v1/health')).toBe('http://10.0.0.2:8080/api/v1/health');
  });

  it('请求失败也是 ApiError：不是浏览器的 SecurityError', async () => {
    breakStorage();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    const error = await request(apiUrl('/api/v1/health')).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'ApiError', status: 0 });
    expect((error as Error).message).not.toContain('SecurityError');
  });

  it('存储坏掉时也能正常发请求（地址退回同源）', async () => {
    breakStorage();
    const fakeFetch = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await expect(request(apiUrl('/api/v1/health'))).resolves.toMatchObject({ status: 200 });
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });
});
