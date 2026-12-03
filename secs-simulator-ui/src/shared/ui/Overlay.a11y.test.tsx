// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { Overlay } from './Overlay';
import { Modal } from './Modal';

/**
 * 浮层底座的契约：Esc 用的是"当前的"关闭回调、Tab 圈在浮层里、
 * 关闭后焦点还给打开它的那个元素。
 *
 * <p>以前监听器只注册一次，闭包里那份 onClose 停在第一次渲染：
 * 调用方的状态变了以后，Esc 关掉的是旧逻辑。</p>
 */

afterEach(() => {
  cleanupComponents();
});

describe('Overlay', () => {
  it('Esc 用的是当前的 onClose，不是第一次渲染那一份', async () => {
    const user = userEvent.setup();
    const first = vi.fn();
    const second = vi.fn();

    const { rerender } = renderComponent(
      <Overlay onClose={first}>
        <button type="button">内容</button>
      </Overlay>,
    );

    /* 调用方换了一份 onClose（常见于"关掉后要按新状态收尾"） */
    rerender(
      <Overlay onClose={second}>
        <button type="button">内容</button>
      </Overlay>,
    );

    await user.keyboard('{Escape}');

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('Tab 在浮层里循环，不会跑到外面的元素上', async () => {
    const user = userEvent.setup();
    renderComponent(
      <div>
        <button type="button">外面</button>
        <Overlay onClose={() => undefined}>
          <button type="button">第一</button>
          <button type="button">第二</button>
        </Overlay>
      </div>,
    );

    const first = screen.getByRole('button', { name: '第一' });
    const second = screen.getByRole('button', { name: '第二' });
    const outside = screen.getByRole('button', { name: '外面' });

    /* 打开时焦点就送进浮层 */
    expect(document.activeElement).toBe(first);

    await user.tab();
    expect(document.activeElement).toBe(second);

    /* 再按一次绕回第一条（循环，而不是走到"外面"那个按钮） */
    await user.tab();
    expect(document.activeElement).toBe(first);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(second);
    expect(outside).not.toBe(document.activeElement);
  });

  it('关闭后焦点回到打开它的那个元素', async () => {
    const user = userEvent.setup();

    function Host(): JSX.Element {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>打开</button>
          {open && (
            <Overlay onClose={() => setOpen(false)}>
              <button type="button">里面</button>
            </Overlay>
          )}
        </div>
      );
    }

    renderComponent(<Host />);
    const opener = screen.getByRole('button', { name: '打开' });
    await user.click(opener);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: '里面' }));

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('button', { name: '里面' })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('打开它的元素已经被删掉时，焦点也不会停在死节点上', async () => {
    const user = userEvent.setup();

    function Host(): JSX.Element {
      const [open, setOpen] = useState(false);
      const [gone, setGone] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>打开</button>
          <button type="button" onClick={() => setGone(true)}>删掉它</button>
          {gone && <span>原来的按钮没了</span>}
          {open && (
            <Overlay onClose={() => setOpen(false)}>
              <button type="button">里面</button>
            </Overlay>
          )}
        </div>
      );
    }

    renderComponent(<Host />);
    const opener = screen.getByRole('button', { name: '打开' });
    await user.click(opener);

    /* 打开浮层以后，把"打开它的那个元素"从 DOM 里拿掉 */
    opener.remove();

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('button', { name: '里面' })).toBeNull();
    expect(document.activeElement).not.toBe(opener);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('Modal 拖拽监听', () => {
  it('拖拽途中卸载时，window 上的指针监听要收掉', () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');

    const { unmount } = renderComponent(
      <Modal open title="标题" onClose={() => undefined}>
        <p>内容</p>
      </Modal>,
    );

    const handle = document.querySelector('.modal-resize.e');
    expect(handle).not.toBeNull();
    /* jsdom 没有 PointerEvent，用 MouseEvent 顶一下：React 按事件名分发，够用了 */
    handle?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));

    const moveAdded = added.mock.calls.filter(([type]) => type === 'pointermove');
    expect(moveAdded.length).toBeGreaterThan(0);

    unmount();

    const moveRemoved = removed.mock.calls.filter(([type]) => type === 'pointermove');
    expect(moveRemoved.length).toBeGreaterThan(0);
    added.mockRestore();
    removed.mockRestore();
  });
});
