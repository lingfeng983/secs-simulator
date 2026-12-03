// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { ToastHost } from './ToastHost';
import type { Toast } from '../../state/useToasts';

/**
 * 提示条的无障碍口径：失败要立刻念出来，其余提示不打断读屏。
 */

afterEach(() => {
  cleanupComponents();
});

function toast(kind: Toast['kind'], id: number): Toast {
  return { id, kind, title: `${kind} 标题`, detail: '细节', at: 0 };
}

describe('ToastHost', () => {
  it('失败提示走 assertive（role=alert），别埋在 polite 队列里', () => {
    renderComponent(
      <ToastHost toasts={[toast('error', 1)]} onDismiss={() => undefined} onDismissAll={() => undefined} />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('toast-error');
    expect(alert.textContent).toContain('error 标题');
    expect(alert.textContent).toContain('细节');
  });

  it('成功与提示走 polite（role=status）', () => {
    renderComponent(
      <ToastHost
        toasts={[toast('success', 1), toast('info', 2)]}
        onDismiss={() => undefined}
        onDismissAll={() => undefined}
      />,
    );

    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('容器本身不再是一个笼统的 polite 区：每条提示自己管自己的播报', () => {
    renderComponent(
      <ToastHost toasts={[toast('error', 1)]} onDismiss={() => undefined} onDismissAll={() => undefined} />,
    );

    const host = document.querySelector('.toast-host');
    expect(host?.getAttribute('role')).toBeNull();
    expect(host?.getAttribute('aria-live')).toBeNull();
  });
});
