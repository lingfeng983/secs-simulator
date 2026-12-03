// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { useThemeVersion } from './useThemeVersion';
import { actSync, flush, renderHook } from '../test/renderHook';

/**
 * 主题版本号是给 canvas 用的：曲线是用 getComputedStyle 取色画的，
 * 主题相关的 CSS 变量换了，它不会自己重画——只能靠这个版本号通知一遍。
 *
 * <p>主色写在 {@code data-accent} 上、字号缩放写在内联的 {@code --font-scale} 上，
 * 以前只盯着 data-theme / data-density，换主色时曲线还是旧颜色。</p>
 */

afterEach(() => {
  document.documentElement.removeAttribute('data-accent');
  document.documentElement.style.removeProperty('--font-scale');
  document.documentElement.style.removeProperty('--gap');
});

describe('useThemeVersion', () => {
  it('换主色（data-accent）要 bump：画布据此重画', async () => {
    const hook = renderHook(() => useThemeVersion());
    await flush();
    const before = hook.result.current;

    actSync(() => {
      document.documentElement.dataset.accent = 'teal';
    });
    await flush();

    expect(hook.result.current).toBeGreaterThan(before);
    hook.unmount();
  });

  it('字号缩放（--font-scale）要 bump', async () => {
    const hook = renderHook(() => useThemeVersion());
    await flush();
    const before = hook.result.current;

    actSync(() => {
      document.documentElement.style.setProperty('--font-scale', '1.25');
    });
    await flush();

    expect(hook.result.current).toBeGreaterThan(before);
    hook.unmount();
  });

  it('跟画布无关的内联样式变化不 bump（别白重画）', async () => {
    const hook = renderHook(() => useThemeVersion());
    await flush();
    document.documentElement.style.setProperty('--font-scale', '1');
    await flush();
    const before = hook.result.current;

    actSync(() => {
      document.documentElement.style.setProperty('--gap', '14px');
    });
    await flush();

    expect(hook.result.current).toBe(before);
    hook.unmount();
  });

  it('换主题（data-theme）照旧 bump', async () => {
    const hook = renderHook(() => useThemeVersion());
    await flush();
    const before = hook.result.current;

    actSync(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await flush();

    expect(hook.result.current).toBeGreaterThan(before);
    hook.unmount();
  });
});
