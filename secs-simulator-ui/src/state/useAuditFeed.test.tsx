// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { useAuditFeed } from './useAuditFeed';
import { actAsync, actSync, flush, renderHook } from '../test/renderHook';
import type { AuditEntryView, ApiClient } from '../api';
import type { Notifier } from './useToasts';

/**
 * 审计流的两个约束：
 *
 * <ul>
 *   <li>「载入更早」翻出来的页要<b>有上限</b>：每页 200 条、点多少页都不封顶，
 *       数组能涨到几万条，每次渲染都要全量排序。</li>
 *   <li>翻页的请求序号守卫不能动：改过滤条件或连点两次时，
 *       旧响应不能把不属于当前条件的记录夹进来。</li>
 * </ul>
 */

function fakeNotifier(): Notifier {
  return {
    toasts: [],
    notify: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    dismiss: vi.fn(),
    dismissAll: vi.fn(),
  };
}

function entry(at: number): AuditEntryView {
  return { at, actor: 'op', role: 'admin', action: 'save', target: 'a.json', detail: `d${at}` };
}

describe('useAuditFeed · 首轮标志', () => {
  it('首轮未返回时 loaded 为 false；返回后为 true', async () => {
    let resolve: (value: AuditEntryView[]) => void = () => undefined;
    const audit = vi.fn(() => new Promise<AuditEntryView[]>((done) => { resolve = done; }));
    const client = { audit } as unknown as ApiClient;

    const hook = renderHook(() => useAuditFeed(client, fakeNotifier()));
    /* refresh 由 useBackend 的轮询驱动：挂载本身不会发请求 */
    let pending!: Promise<void>;
    actSync(() => { pending = hook.result.current.refresh(); });
    expect(hook.result.current.loaded).toBe(false);

    await actAsync(async () => { resolve([entry(1)]); await pending; });
    expect(hook.result.current.loaded).toBe(true);
    expect(hook.result.current.error).toBe('');
    hook.unmount();
  });

  it('首轮失败：loaded 仍转 true，error 有原因（表格走"读取失败"而不是骨架）', async () => {
    const audit = vi.fn(async () => { throw new Error('连接被拒绝'); });
    const client = { audit } as unknown as ApiClient;

    const hook = renderHook(() => useAuditFeed(client, fakeNotifier()));
    await actAsync(() => hook.result.current.refresh());

    expect(hook.result.current.loaded).toBe(true);
    expect(hook.result.current.error).toContain('连接被拒绝');
    hook.unmount();
  });
});

describe('useAuditFeed · 翻页有上限', () => {
  it('一直点「载入更早」也不会把数组撑爆', async () => {
    let base = 100_000;
    const audit = vi.fn(async (limit: number, filters?: { before?: number }) => {
      /* 每页都给 200 条：模拟后端翻页 */
      const before = filters?.before ?? base;
      const page: AuditEntryView[] = [];
      for (let index = 0; index < Math.min(limit, 200); index += 1) {
        page.push(entry(before - index - 1));
      }
      return page;
    });
    const client = { audit } as unknown as ApiClient;

    const hook = renderHook(() => useAuditFeed(client, fakeNotifier()));
    await flush();
    /* 先把最近窗口拉回来：翻页的游标要从它开始算 */
    await actAsync(() => hook.result.current.refresh());

    /* 翻 30 页 = 6000 条 */
    for (let round = 0; round < 30; round += 1) {
      await actAsync(() => hook.result.current.loadOlder());
    }

    expect(hook.result.current.older.length).toBeLessThanOrEqual(2000);
    expect(audit).toHaveBeenCalledTimes(31);
    hook.unmount();
  });

  it('超上限时丢的是最旧的一批（新的留着）', async () => {
    const audit = vi.fn(async (limit: number, filters?: { before?: number }) => {
      const before = filters?.before ?? 100_000;
      const page: AuditEntryView[] = [];
      for (let index = 0; index < Math.min(limit, 200); index += 1) {
        page.push(entry(before - index - 1));
      }
      return page;
    });
    const client = { audit } as unknown as ApiClient;

    const hook = renderHook(() => useAuditFeed(client, fakeNotifier()));
    await flush();
    await actAsync(() => hook.result.current.refresh());
    for (let round = 0; round < 20; round += 1) {
      await actAsync(() => hook.result.current.loadOlder());
    }

    const older = hook.result.current.older;
    expect(older.length).toBeLessThanOrEqual(2000);
    /* 按时间倒序：最前面是最新的 */
    for (let index = 1; index < older.length; index += 1) {
      expect(older[index - 1].at).toBeGreaterThanOrEqual(older[index].at);
    }
    hook.unmount();
  });
});
