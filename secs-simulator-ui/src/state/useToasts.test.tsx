// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useToasts } from './useToasts';
import { actSync, flush, renderHook } from '../test/renderHook';

/**
 * 提示中心的引用稳定性。
 *
 * <p>这是"后端没启动时终端刷屏"的根因：调用方普遍把 notifier 写进 effect
 * 依赖（`useEffect(..., [client, notifier])`）。只要弹一条提示就换一个新对象，
 * 失败一次就会重新发起一次请求，形成自激循环——后端不可达时一秒能打出上百条
 * 代理错误。这里把契约钉住：<b>弹提示不改变 notifier 的引用</b>，列表仍要更新。</p>
 */
describe('useToasts · 引用稳定', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('弹提示不换 notifier 引用，但 toasts 会更新', async () => {
    const hook = renderHook(() => useToasts());
    const first = hook.result.current;

    actSync(() => first.error('读取模板清单失败', '连不上后端'));
    await flush();

    /* 引用不变：effect 的依赖数组不会因此判定为"变了"而重跑 */
    expect(hook.result.current).toBe(first);
    /* 值照常更新：界面上的提示条还得出来 */
    expect(first.toasts).toHaveLength(1);
    expect(first.toasts[0]?.title).toBe('读取模板清单失败');
    hook.unmount();
  });

  it('多条提示累积，引用依旧不变', async () => {
    const hook = renderHook(() => useToasts());
    const first = hook.result.current;

    actSync(() => first.warn('第一条'));
    await flush();
    actSync(() => first.info('第二条'));
    await flush();

    expect(hook.result.current).toBe(first);
    expect(first.toasts.map((toast) => toast.title)).toEqual(['第一条', '第二条']);
    hook.unmount();
  });

  it('动作函数本身也稳定：同一个 error 引用可以直接进依赖数组', async () => {
    const hook = renderHook(() => useToasts());
    const { error } = hook.result.current;

    actSync(() => error('随便失败一次'));
    await flush();

    expect(hook.result.current.error).toBe(error);
    hook.unmount();
  });

  it('同类型同标题重复提示合并成一条并刷新补充说明，不同标题各自保留', async () => {
    const hook = renderHook(() => useToasts());
    const n = hook.result.current;
    actSync(() => n.error('连不上后端', '第一次'));
    actSync(() => n.error('连不上后端', '第二次'));
    actSync(() => n.success('连不上后端'));
    await flush();

    expect(hook.result.current.toasts).toHaveLength(2);
    const err = hook.result.current.toasts.find((t) => t.kind === 'error');
    expect(err?.detail).toBe('第二次');
    /* dismiss 后再弹同标题会生成新提示 */
    if (err !== undefined) {
      actSync(() => n.dismiss(err.id));
    }
    expect(hook.result.current.toasts).toHaveLength(1);
    hook.unmount();
  });

  it('同时最多保留 3 条提示，超出顶掉最旧的；dismissAll 清空', async () => {
    const hook = renderHook(() => useToasts());
    const n = hook.result.current;
    actSync(() => {
      n.info('第1条');
      n.info('第2条');
      n.info('第3条');
      n.info('第4条');
      n.info('第5条');
    });
    await flush();
    expect(hook.result.current.toasts.map((t) => t.title)).toEqual(['第3条', '第4条', '第5条']);
    actSync(() => n.dismissAll());
    expect(hook.result.current.toasts).toHaveLength(0);
    hook.unmount();
  });
});
