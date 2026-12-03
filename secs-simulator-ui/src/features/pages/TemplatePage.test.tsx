// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TemplatePage } from './TemplatePage';
import { useToasts } from '../../state/useToasts';
import { ToastHost } from '../../shared/ui/ToastHost';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import type { BackendController } from '../../state/useBackend';
import type { ApiClient } from '../../api';
import type { PanelBaseProps } from '../panels/types';

/**
 * 模板页 × 后端不可达。
 *
 * <p>这是"后端没启动时 vite 代理刷屏"的现场复现：页面加载模板清单失败，
 * 弹出错误提示；如果 notifier 的引用跟着提示列表一起变，effect 就会重跑、
 * 再发一次请求、再弹一次提示——一秒能滚出上百条代理错误。</p>
 *
 * <p>这里用<b>真实的</b> useToasts（不是假的），只把后端客户端换成"必定失败"，
 * 断言失败提示只弹一次、请求也只发一次。</p>
 */

afterEach(() => {
  cleanupComponents();
});

/** 一个必定失败的后端：模拟后端未启动时的 ECONNREFUSED。 */
function failingClient(): { client: ApiClient; templates: ReturnType<typeof vi.fn> } {
  const templates = vi.fn(async () => {
    throw new Error('请求失败：Failed to fetch');
  });
  const client = {
    templates,
    paramTemplates: vi.fn(async () => []),
  } as unknown as ApiClient;
  return { client, templates };
}

describe('TemplatePage · 后端不可达时不形成自激循环', () => {
  it('模板清单只请求一次，失败提示也只弹一次', async () => {
    const { client, templates } = failingClient();
    const backend = { client } as unknown as BackendController;

    /* 关键：用真实的 notifier。它的引用稳定性就是本测试要守住的契约 */
    function Host(): JSX.Element {
      const notifier = useToasts();
      const props: PanelBaseProps = {
        backend,
        notifier,
        preferences: {} as never,
        updatePreferences: () => undefined,
      };
      return (
        <>
          <TemplatePage {...props} />
          <ToastHost toasts={notifier.toasts} onDismiss={notifier.dismiss} onDismissAll={notifier.dismissAll} />
        </>
      );
    }

    const view = renderComponent(<Host />);
    /* 等失败提示真正挂到界面上（含随后的重渲染） */
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(templates).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('读取模板清单失败');

    /* 再放一段时间：如果 effect 会重跑，这么长足够再发好几条请求 */
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(templates).toHaveBeenCalledTimes(1);
    /* 提示条只有一条：不是把错误吞掉，而是只说一次 */
    expect(view.container.querySelectorAll('.toast-host [role="alert"]')).toHaveLength(1);
    view.unmount();
  });
});
