// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './base';
import { updateApi } from './update';

/**
 * 更新检查端点：只查不装，但失败要给出可读原因，缺字段不能把 undefined 带到界面上。
 */

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const FULL_BODY = {
  ok: true,
  source: 'github',
  repo: 'lingfeng983/secs-simulator',
  currentVersion: '3.7.1',
  latestVersion: '3.8.0',
  updateAvailable: true,
  releaseName: 'SECS Simulator 3.8.0',
  releaseUrl: 'https://github.com/lingfeng983/secs-simulator/releases/tag/v3.8.0',
  publishedAt: '2026-12-26T08:00:00Z',
  notes: '- 远程更新检查',
  assets: [{
    name: 'SECS.Simulator_3.8.0_x64-setup.exe',
    platform: 'windows',
    url: 'https://github.com/lingfeng983/secs-simulator/releases/download/v3.8.0/SECS.Simulator_3.8.0_x64-setup.exe',
    size: 73400320,
  }],
  checkedAt: 1798252014000,
};

describe('updateApi.checkUpdate', () => {
  it('默认走缓存查询并保留更新说明与下载项', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(FULL_BODY), { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    const status = await updateApi.checkUpdate();

    const url = String(fakeFetch.mock.calls[0]?.[0]);
    expect(url).toBe('/api/v2/system/update');
    expect(status.ok).toBe(true);
    expect(status.currentVersion).toBe('3.7.1');
    expect(status.latestVersion).toBe('3.8.0');
    expect(status.updateAvailable).toBe(true);
    expect(status.notes).toBe('- 远程更新检查');
    expect(status.assets).toHaveLength(1);
    expect(status.assets[0]?.platform).toBe('windows');
    expect(status.checkedAt).toBe(1798252014000);
  });

  it('refresh=true 时带强制刷新查询串', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(FULL_BODY), { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    await updateApi.checkUpdate(true);

    expect(String(fakeFetch.mock.calls[0]?.[0])).toBe('/api/v2/system/update?refresh=1');
  });

  it('响应缺字段时给出安全默认值', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    const status = await updateApi.checkUpdate();

    expect(status.ok).toBe(true);
    expect(status.latestVersion).toBe('');
    expect(status.updateAvailable).toBe(false);
    expect(status.assets).toEqual([]);
    expect(status.checkedAt).toBe(0);
  });

  it('上游失败时转成带原因与错误码的 ApiError', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({
      ok: false,
      error: 'update-check-failed',
      message: 'GitHub 访问受限（403），可能触发了匿名访问频率限制，请稍后再试',
    }), { status: 502 }));
    vi.stubGlobal('fetch', fakeFetch);

    const failure = await updateApi.checkUpdate().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(502);
    expect((failure as ApiError).code).toBe('update-check-failed');
    expect((failure as ApiError).message).toContain('访问受限');
  });

  it('带出版本差异摘要；老后端没有这个字段时回空数组', async () => {
    const withChanges = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({
        ...FULL_BODY,
        changes: [{ version: '3.7.2', name: '3.7.2', publishedAt: '2026-12-20T00:00:00Z', notes: '修了一处' }],
      }), { status: 200 }));
    vi.stubGlobal('fetch', withChanges);

    const status = await updateApi.checkUpdate();

    expect(status.changes).toHaveLength(1);
    expect(status.changes[0]?.version).toBe('3.7.2');

    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(FULL_BODY), { status: 200 })));
    expect((await updateApi.checkUpdate()).changes).toEqual([]);
  });
});

describe('updateApi.downloadUpdateAsset', () => {
  it('成功时回传路径、大小与校验值', async () => {
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({
        ok: true,
        name: 'SECS.Simulator_3.8.0_x64-setup.exe',
        path: 'C:/Users/me/AppData/Roaming/SecsSimulator/updates/SECS.Simulator_3.8.0_x64-setup.exe',
        size: 73400320,
        sha256: 'abcdef0123456789',
      }), { status: 200 }));
    vi.stubGlobal('fetch', fakeFetch);

    const result = await updateApi.downloadUpdateAsset('SECS.Simulator_3.8.0_x64-setup.exe');

    expect(String(fakeFetch.mock.calls[0]?.[0])).toBe('/api/v2/system/update/download');
    expect(JSON.parse(String((fakeFetch.mock.calls[0]?.[1] as RequestInit).body)))
      .toEqual({ asset: 'SECS.Simulator_3.8.0_x64-setup.exe' });
    expect(result.size).toBe(73400320);
    expect(result.sha256).toBe('abcdef0123456789');
  });

  it('失败时把后端给的人话原因带出来', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({
        ok: false,
        error: 'update-download-failed',
        message: '下载的大小与发布页不一致（10 字节 ≠ 20 字节）',
      }), { status: 502 })));

    const failure = await updateApi.downloadUpdateAsset('setup.exe').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe('update-download-failed');
    expect((failure as ApiError).message).toContain('大小与发布页不一致');
  });

  it('后端没给原因时至少说清状态码', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response('{}', { status: 502 })));

    const failure = await updateApi.downloadUpdateAsset('setup.exe').catch((error: unknown) => error);

    expect((failure as ApiError).message).toContain('502');
  });
});
