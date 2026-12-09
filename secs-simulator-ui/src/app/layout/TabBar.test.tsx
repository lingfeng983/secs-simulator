// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { TabBar } from './TabBar';
import type { AppTab } from './tabs';

/** 页签批量关闭菜单的键盘入口（W16）：以前只有右键能开，键盘用户完全够不着。 */

const TABS: AppTab[] = [
  { id: 'workbench', label: '工作台', hash: '' },
  { id: 'device:D1', label: 'ETCH01', hash: '' },
  { id: 'audit', label: '审计', hash: '' },
];

function mount() {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const onCloseMany = vi.fn();
  const view = renderComponent(
    <TabBar tabs={TABS} activeId="device:D1" onSelect={onSelect} onClose={onClose} onCloseMany={onCloseMany} />,
  );
  return { view, onSelect, onClose, onCloseMany };
}

/** 打开第二页签的菜单：Shift+F10，与右键等价。 */
function openByKeyboard(view: ReturnType<typeof mount>['view']): HTMLElement {
  const label = view.container.querySelectorAll<HTMLButtonElement>('.app-tab-label')[1];
  label.focus();
  fireEvent.keyDown(label, { key: 'F10', shiftKey: true });
  return label;
}

afterEach(() => {
  cleanupComponents();
});

describe('页签右键菜单的键盘操作', () => {
  it('Shift+F10 打开菜单，焦点落在第一个可用项', () => {
    const { view } = mount();
    const label = openByKeyboard(view);

    expect(view.getByRole('menu')).toBeTruthy();
    expect(document.activeElement?.textContent).toContain('关闭当前');
    expect(label.getAttribute('aria-expanded')).toBe('true');
    view.unmount();
  });

  it('上下键在可用项之间循环，跳过禁用项', () => {
    const { view } = mount();
    openByKeyboard(view);

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('关闭其他');
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toContain('关闭当前');
    /* 从第一项再往上绕到最后一个可用项 */
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toContain('关闭全部');
    view.unmount();
  });

  it('Esc 关闭菜单并把焦点还给原来的页签', () => {
    const { view } = mount();
    const label = openByKeyboard(view);
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('关闭其他');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(view.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(label);
    expect(label.getAttribute('aria-expanded')).toBe('false');
    view.unmount();
  });
});
