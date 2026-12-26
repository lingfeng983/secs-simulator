// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditingClaim } from './useEditingClaim';
import { actSync, renderHook } from '../test/renderHook';
import type { BackendController } from './useBackend';

/**
 * 编辑声明的心跳：打开就声明、周期续期、离开撤销。
 *
 * <p>续期与撤销都要有——只声明不撤销会让别人一直看到「他人编辑中」，
 * 只撤销不续期则 45 秒后声明自己消失。声明失败必须静默：它只是给别人看的提示，
 * 不该因为后端抖了一下就在编辑页上弹错误。</p>
 */
function makeBackend(claim: () => Promise<number>, release: () => Promise<number>): BackendController {
  return { client: { claimEditing: claim, releaseEditing: release } } as unknown as BackendController;
}

describe('useEditingClaim', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('挂载即声明、周期续期、卸载撤销', () => {
    const claim = vi.fn(async () => 200);
    const release = vi.fn(async () => 200);
    const hook = renderHook(() => useEditingClaim(makeBackend(claim, release), 'demo-etch.json'));

    expect(claim).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenLastCalledWith('demo-etch.json');

    actSync(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(claim).toHaveBeenCalledTimes(2);

    hook.unmount();
    expect(release).toHaveBeenCalledWith('demo-etch.json');
  });

  it('没有配置名或没有后端连接时不发任何请求', () => {
    const claim = vi.fn(async () => 200);
    const release = vi.fn(async () => 200);
    const backend = makeBackend(claim, release);
    const empty = renderHook(() => useEditingClaim(backend, ''));
    const offline = renderHook(() => useEditingClaim({ client: null } as unknown as BackendController, 'a.json'));
    const missing = renderHook(() => useEditingClaim({} as unknown as BackendController, 'a.json'));

    expect(claim).not.toHaveBeenCalled();
    empty.unmount();
    offline.unmount();
    missing.unmount();
    expect(release).not.toHaveBeenCalled();
  });

  it('声明失败不抛错：它只是给别人看的提示', async () => {
    const claim = vi.fn(async () => {
      throw new Error('后端不可达');
    });
    const release = vi.fn(async () => 200);
    const hook = renderHook(() => useEditingClaim(makeBackend(claim, release), 'demo-etch.json'));

    await Promise.resolve();
    expect(claim).toHaveBeenCalledTimes(1);

    hook.unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
