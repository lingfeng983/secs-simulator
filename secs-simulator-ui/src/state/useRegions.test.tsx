// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { useRegions } from './useRegions';
import { flush, renderHook } from '../test/renderHook';

/**
 * 区域分组存的是浏览器偏好，坏了也不能让整页崩掉。
 *
 * <p>以前 {@code cleanName} 直接 {@code value.trim()}：存进来一个数字
 * （别的脚本、旧版本、手改的 localStorage 都可能这样），
 * 渲染时就会抛 "123.trim is not a function"，整个页面白屏。</p>
 */

const STORAGE_KEY = 'secs.ui.regions';

beforeEach(() => {
  window.localStorage.clear();
});

describe('useRegions · 坏数据不能炸渲染', () => {
  it('分组名是数字：照样渲染，当成没分组', async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ devices: { x: 123 } }));

    const hook = renderHook(() => useRegions());
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    expect(hook.result.current.deviceRegion('x')).toBe('Default');
    hook.unmount();
  });

  it('整个值不是 JSON：回到默认分组', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'not json at all');

    const hook = renderHook(() => useRegions());
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    hook.unmount();
  });

  it('整个值是一个字符串：也当默认值', async () => {
    window.localStorage.setItem(STORAGE_KEY, '"just a string"');

    const hook = renderHook(() => useRegions());
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    hook.unmount();
  });

  it('分组名是对象：一律当没分组', async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      names: [{ nope: true }],
      hosts: { h1: { also: 'nope' } },
    }));

    const hook = renderHook(() => useRegions());
    await flush();

    expect(hook.result.current.names).toEqual(['Default']);
    expect(hook.result.current.hostRegion('h1')).toBe('Default');
    hook.unmount();
  });

  it('正常数据照旧能用', async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      names: ['产线A'],
      devices: { 'line1.json': '产线A' },
    }));

    const hook = renderHook(() => useRegions());
    await flush();

    expect(hook.result.current.names).toEqual(['Default', '产线A']);
    expect(hook.result.current.deviceRegion('line1.json')).toBe('产线A');
    hook.unmount();
  });
});
