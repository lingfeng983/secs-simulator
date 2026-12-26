// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, UpdateStatus } from '../api';
import { actAsync, flush, renderHook } from '../test/renderHook';
import { useUpdateCheck } from './useUpdateCheck';

/**
 * 更新检查 hook：启动后自动查一次、失败不打扰、手动刷新绕过缓存。
 */

const STATUS: UpdateStatus = {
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
  assets: [],
  changes: [],
  checkedAt: 1798252014000,
};

function clientWith(checkUpdate: ReturnType<typeof vi.fn>): ApiClient {
  return { checkUpdate } as unknown as ApiClient;
}

describe('useUpdateCheck', () => {
  it('后端可用后自动检查一次，之后重渲染不重复请求', async () => {
    const checkUpdate = vi.fn(async () => STATUS);
    const hook = renderHook(() => useUpdateCheck(clientWith(checkUpdate), true));
    await flush();

    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(checkUpdate).toHaveBeenCalledWith(false);
    expect(hook.result.current.status?.latestVersion).toBe('3.8.0');
    expect(hook.result.current.error).toBe('');
    expect(hook.result.current.checking).toBe(false);

    hook.rerender();
    await flush();
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it('后端还不可用时不发请求，恢复可用后补查一次', async () => {
    const checkUpdate = vi.fn(async () => STATUS);
    const client = clientWith(checkUpdate);
    let enabled = false;
    const hook = renderHook(() => useUpdateCheck(client, enabled));
    await flush();
    expect(checkUpdate).not.toHaveBeenCalled();

    enabled = true;
    hook.rerender();
    await flush();
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it('自动检查失败时记下原因，手动刷新强制重查并清掉错误', async () => {
    const checkUpdate = vi.fn()
      .mockRejectedValueOnce(new Error('502 GitHub 访问受限（403）'))
      .mockResolvedValueOnce(STATUS);
    const hook = renderHook(() => useUpdateCheck(clientWith(checkUpdate), true));
    await flush();

    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBeNull();
    expect(hook.result.current.error).toContain('访问受限');

    await actAsync(() => hook.result.current.refresh());
    expect(checkUpdate).toHaveBeenLastCalledWith(true);
    expect(hook.result.current.error).toBe('');
    expect(hook.result.current.status?.updateAvailable).toBe(true);
    hook.unmount();
  });

  it('检查进行中标记 checking，完成后复位', async () => {
    let resolve!: (value: UpdateStatus) => void;
    const pending = new Promise<UpdateStatus>((done) => {
      resolve = done;
    });
    const checkUpdate = vi.fn(() => pending);
    const hook = renderHook(() => useUpdateCheck(clientWith(checkUpdate), true));

    expect(hook.result.current.checking).toBe(true);
    await actAsync(async () => {
      resolve(STATUS);
      await pending;
    });
    await flush();
    expect(hook.result.current.checking).toBe(false);
    expect(hook.result.current.status?.latestVersion).toBe('3.8.0');
    hook.unmount();
  });

  it('没有后端客户端时不发请求', async () => {
    const hook = renderHook(() => useUpdateCheck(null, true));
    await flush();
    expect(hook.result.current.status).toBeNull();
    expect(hook.result.current.checking).toBe(false);
    hook.unmount();
  });
});
