// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRegions } from './useRegions';
import { actSync, flush, renderHook } from '../test/renderHook';
import type { UiRegions } from '../api';

/**
 * 区域分组：后端持久化之后，坏数据仍然不能炸渲染，保存失败也不能假装成功。
 *
 * <p>分组从 localStorage 搬到 config.db，读取路径换成了 HTTP：
 * 后端可能返回旧版本/手改库留下的脏值，保存也可能因为后端不可达失败——
 * 这两条都不能让界面白屏，也不能显示一个其实没存上的分组。</p>
 */

const LEGACY_KEY = 'secs.ui.regions';

const EMPTY: UiRegions = { names: ['Default'], devices: {}, hosts: {} };

function fakeClient(
  view: UiRegions,
  save: (regions: UiRegions) => Promise<void> = async () => undefined,
) {
  const regions = vi.fn(async () => view);
  const saveRegions = vi.fn(save);
  return { client: { regions, saveRegions }, regions, saveRegions };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('useRegions · 读后端', () => {
  it('后端为空：只有默认分组', async () => {
    const { client, regions } = fakeClient(EMPTY);
    const hook = renderHook(() => useRegions(client));
    await flush();

    expect(regions).toHaveBeenCalledTimes(1);
    expect(hook.result.current.names).toEqual(['Default']);
    expect(hook.result.current.deviceRegion('x')).toBe('Default');
    hook.unmount();
  });

  it('正常数据照旧能用', async () => {
    const { client } = fakeClient({
      names: ['Default', '产线A'],
      devices: { 'line1.json': '产线A' },
      hosts: {},
    });
    const hook = renderHook(() => useRegions(client));
    await flush();

    expect(hook.result.current.names).toEqual(['Default', '产线A']);
    expect(hook.result.current.deviceRegion('line1.json')).toBe('产线A');
    hook.unmount();
  });

  it('分组名是数字/对象：照样渲染，当成没分组', async () => {
    const dirty = {
      names: [123, { nope: true }] as unknown as string[],
      devices: { x: 123 as unknown as string },
      hosts: { h1: { also: 'nope' } as unknown as string },
    };
    const { client } = fakeClient(dirty);
    const hook = renderHook(() => useRegions(client));
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    expect(hook.result.current.deviceRegion('x')).toBe('Default');
    expect(hook.result.current.hostRegion('h1')).toBe('Default');
    hook.unmount();
  });

  it('后端不可达：按默认分组显示，不崩也不阻塞渲染', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = {
      regions: vi.fn(async (): Promise<UiRegions> => Promise.reject(new Error('offline'))),
      saveRegions: vi.fn(async () => undefined),
    };
    const hook = renderHook(() => useRegions(client));
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    expect(error).toHaveBeenCalled();
    hook.unmount();
  });
});

describe('useRegions · 保存', () => {
  it('改一台设备的区域：先乐观生效，再把整份分组发给后端', async () => {
    const { client, saveRegions } = fakeClient(EMPTY);
    const hook = renderHook(() => useRegions(client));
    await flush();

    actSync(() => hook.result.current.setDeviceRegion('line1.json', '产线A'));
    expect(hook.result.current.deviceRegion('line1.json')).toBe('产线A');
    await flush();

    expect(saveRegions).toHaveBeenCalledTimes(1);
    expect(saveRegions.mock.calls[0][0]).toMatchObject({
      names: ['Default', '产线A'],
      devices: { 'line1.json': '产线A' },
      hosts: {},
    });
    hook.unmount();
  });

  it('连续改多台：PUT 串行发出，最后一条带着全部归属', async () => {
    const { client, saveRegions } = fakeClient(EMPTY);
    const hook = renderHook(() => useRegions(client));
    await flush();

    actSync(() => hook.result.current.setDeviceRegion('a.json', '产线A'));
    actSync(() => hook.result.current.setDeviceRegion('b.json', '产线B'));
    await flush(6);

    expect(saveRegions).toHaveBeenCalledTimes(2);
    const last = saveRegions.mock.calls[1][0];
    expect(last.devices).toEqual({ 'a.json': '产线A', 'b.json': '产线B' });
    hook.unmount();
  });

  it('保存失败：拉回服务端版本，不假装已经保存', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const saveRegions = vi.fn(async (_regions: UiRegions): Promise<void> => {
      throw new Error('save failed');
    });
    const { client } = fakeClient(EMPTY, saveRegions);    const hook = renderHook(() => useRegions(client));
    await flush();

    actSync(() => hook.result.current.setDeviceRegion('line1.json', '产线A'));
    await flush(6);

    expect(error).toHaveBeenCalled();
    expect(hook.result.current.deviceRegion('line1.json')).toBe('Default');
    hook.unmount();
  });
});

describe('useRegions · 旧数据迁移', () => {
  it('后端还没存过：把 localStorage 里的旧分组推上去并清掉旧键', async () => {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify({
      names: ['产线A'],
      devices: { 'line1.json': '产线A' },
    }));
    const { client, saveRegions } = fakeClient(EMPTY);
    const hook = renderHook(() => useRegions(client));
    await flush(6);

    expect(hook.result.current.deviceRegion('line1.json')).toBe('产线A');
    expect(saveRegions).toHaveBeenCalledWith(expect.objectContaining({
      names: ['Default', '产线A'],
      devices: { 'line1.json': '产线A' },
    }));
    expect(window.localStorage.getItem(LEGACY_KEY)).toBeNull();
    hook.unmount();
  });

  it('后端已有分组：以服务端为准，不被旧 localStorage 覆盖', async () => {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify({
      devices: { 'line1.json': '产线B' },
    }));
    const { client, saveRegions } = fakeClient({
      names: ['Default', '产线A'],
      devices: { 'line1.json': '产线A' },
      hosts: {},
    });
    const hook = renderHook(() => useRegions(client));
    await flush(6);

    expect(hook.result.current.deviceRegion('line1.json')).toBe('产线A');
    expect(saveRegions).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('旧值是坏 JSON：忽略它，按后端数据渲染', async () => {
    window.localStorage.setItem(LEGACY_KEY, 'not json at all');
    const { client, saveRegions } = fakeClient(EMPTY);
    const hook = renderHook(() => useRegions(client));
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    expect(saveRegions).not.toHaveBeenCalled();
    hook.unmount();
  });
});
