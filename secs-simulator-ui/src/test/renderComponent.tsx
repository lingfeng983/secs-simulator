import { act } from 'react';
import { cleanup, render, type RenderOptions, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';

/**
 * 最小组件测试台。
 *
 * <p>与 {@link file://./renderHook.tsx} 同一套约定：测试文件首行写
 * {@code // @vitest-environment jsdom}，这里负责把组件挂到真实的 DOM 上，
 * 让 effect、事件与焦点行为都能被触发。</p>
 *
 * <p>项目里的 vitest 没开 globals，所以 {@code afterEach} 不是全局的，
 * testing-library 的自动清理不会生效——每个测试文件要在自己的
 * {@code afterEach} 里调一次 {@link cleanupComponents}。</p>
 */

/** 让 act 认得这是一次受控的测试渲染，否则 React 会打 "not wrapped in act" 警告。 */
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * jsdom 不做布局，也没实现 {@code Element.scrollIntoView}：
 * 组件里"把选中项滚动进视野"那一步会直接抛错。
 * 这里补一个空实现——测试只关心状态对不对，不关心滚动位置。
 */
if (typeof Element !== 'undefined' && Element.prototype.scrollIntoView === undefined) {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {
    /* no-op */
  };
}

export interface RenderComponentResult extends RenderResult {
  /** 卸载：跑 effect 的清理函数（定时器、监听器都该在这里收掉）。 */
  unmount: () => void;
  /** 用新的元素重渲染（父组件换了 props 时用）。 */
  rerender: (ui: ReactNode) => void;
}

/** 挂载一个组件：返回查询句柄。 */
export function renderComponent(
  ui: ReactElement,
  options?: Omit<RenderOptions, 'wrapper'>,
): RenderComponentResult {
  const result = render(ui, options);
  return {
    ...result,
    unmount: () => {
      act(() => {
        result.unmount();
      });
    },
    rerender: (next: ReactNode) => {
      act(() => {
        result.rerender(next);
      });
    },
  };
}

/** 卸载所有已挂载的组件（每个测试文件在 afterEach 里调一次）。 */
export function cleanupComponents(): void {
  cleanup();
}
