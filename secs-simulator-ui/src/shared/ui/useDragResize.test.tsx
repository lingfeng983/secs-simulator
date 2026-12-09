// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '../../test/renderHook';
import { useDragResize } from './useDragResize';
import type { KeyboardEvent } from 'react';

/** 拖拽手柄的键盘入口（W16）：列宽以前只能用鼠标拖，读屏与键盘用户没法调整。 */

function key(name: string): { key: string; preventDefault: ReturnType<typeof vi.fn> } {
  return { key: name, preventDefault: vi.fn() };
}

function mount(value = 200) {
  const onChange = vi.fn();
  const onCommit = vi.fn();
  const view = renderHook(() => useDragResize({
    value, min: 100, max: 500, label: '调整列宽', onChange, onCommit,
  }));
  return { view, onChange, onCommit };
}

describe('拖拽手柄的键盘操作', () => {
  it('暴露完整的 separator 语义与 tabIndex', () => {
    const { view } = mount(200);
    const props = view.result.current.props;
    expect(props.role).toBe('separator');
    expect(props['aria-orientation']).toBe('vertical');
    expect(props['aria-label']).toBe('调整列宽');
    expect(props['aria-valuemin']).toBe(100);
    expect(props['aria-valuemax']).toBe(500);
    expect(props['aria-valuenow']).toBe(200);
    expect(props.tabIndex).toBe(0);
    view.unmount();
  });

  it('左右键按 step 调整，Home/End 到两端，并立即落盘', () => {
    const { view, onChange, onCommit } = mount(200);
    view.result.current.props.onKeyDown(key('ArrowRight') as unknown as KeyboardEvent<HTMLElement>);
    expect(onChange).toHaveBeenLastCalledWith(216);
    expect(onCommit).toHaveBeenLastCalledWith(216);

    view.result.current.props.onKeyDown(key('ArrowLeft') as unknown as KeyboardEvent<HTMLElement>);
    expect(onChange).toHaveBeenLastCalledWith(184);

    view.result.current.props.onKeyDown(key('End') as unknown as KeyboardEvent<HTMLElement>);
    expect(onCommit).toHaveBeenLastCalledWith(500);
    view.result.current.props.onKeyDown(key('Home') as unknown as KeyboardEvent<HTMLElement>);
    expect(onCommit).toHaveBeenLastCalledWith(100);
    view.unmount();
  });

  it('到边界后不越界；无关的键不处理', () => {
    const { view, onChange, onCommit } = mount(495);
    view.result.current.props.onKeyDown(key('ArrowRight') as unknown as KeyboardEvent<HTMLElement>);
    expect(onCommit).toHaveBeenLastCalledWith(500);
    const before = onChange.mock.calls.length;
    view.result.current.props.onKeyDown(key('Tab') as unknown as KeyboardEvent<HTMLElement>);
    expect(onChange).toHaveBeenCalledTimes(before);
    view.unmount();
  });

  it('禁用时不进焦点序列，也不响应键盘', () => {
    const onChange = vi.fn();
    const view = renderHook(() => useDragResize({
      value: 200, min: 100, max: 500, label: '调整列宽', onChange, disabled: true,
    }));
    expect(view.result.current.props.tabIndex).toBe(-1);
    expect(view.result.current.props['aria-disabled']).toBe(true);
    view.result.current.props.onKeyDown(key('ArrowRight') as unknown as KeyboardEvent<HTMLElement>);
    expect(onChange).not.toHaveBeenCalled();
    view.unmount();
  });
});
