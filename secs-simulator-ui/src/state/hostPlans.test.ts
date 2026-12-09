// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsync, actSync, flush, renderHook } from '../test/renderHook';
import type { TracePlan } from '../api';

/**
 * 方案库的差量同步：新增 / 内容变更 / 删除 / 无变化。
 *
 * <p>P0-1 的回归点：编辑保持 id 不变，旧的实现只对"新 id" POST、对"被删 id" DELETE，
 * 于是改名后既不 POST 也不 DELETE，刷新就回到旧名。这里把"内容变了"单独验一遍。</p>
 */

const listHostPlansV2 = vi.fn();
const saveHostPlanV2 = vi.fn();
const deleteHostPlanV2 = vi.fn();

vi.mock('../api', () => ({
  createClient: () => ({ listHostPlansV2, saveHostPlanV2, deleteHostPlanV2 }),
}));

const { useTracePlans } = await import('./hostPlans');

function plan(overrides: Partial<TracePlan> = {}): TracePlan {
  return {
    id: 'p1', name: '方案A', trid: 1, dsper: 1000, totsmp: 100, repgsz: 1,
    svids: '1001', createdAt: 1, ...overrides,
  };
}

/** 挂载并等首轮载入完成；返回 hook 结果与 setPlans。 */
async function mount(initial: TracePlan[]) {
  listHostPlansV2.mockResolvedValue(initial);
  const view = renderHook(() => useTracePlans('host-1'));
  await flush();
  return view;
}

describe('主机方案库差量同步', () => {
  beforeEach(() => {
    listHostPlansV2.mockReset();
    saveHostPlanV2.mockReset().mockResolvedValue(undefined);
    deleteHostPlanV2.mockReset().mockResolvedValue(undefined);
  });

  it('新增一条方案：save 一次，delete 不调用', async () => {
    const view = await mount([]);
    actSync(() => view.result.current[1]((previous) => [...previous, plan()]));
    await flush();

    expect(saveHostPlanV2).toHaveBeenCalledTimes(1);
    expect(saveHostPlanV2.mock.calls[0][2]).toMatchObject({ id: 'p1', name: '方案A' });
    expect(deleteHostPlanV2).not.toHaveBeenCalled();
    view.unmount();
  });

  it('同 id 改内容（编辑改名）：save 一次——这是 P0-1 的回归点', async () => {
    const view = await mount([plan()]);
    actSync(() => view.result.current[1]((previous) => previous.map(
      (item) => (item.id === 'p1' ? { ...item, name: '方案B-已改名' } : item),
    )));
    await flush();

    expect(saveHostPlanV2).toHaveBeenCalledTimes(1);
    expect(saveHostPlanV2.mock.calls[0][2]).toMatchObject({ id: 'p1', name: '方案B-已改名' });
    expect(deleteHostPlanV2).not.toHaveBeenCalled();
    view.unmount();
  });

  it('删除一条方案：delete 一次，save 不调用', async () => {
    const view = await mount([plan()]);
    actSync(() => view.result.current[1](() => []));
    await flush();

    expect(deleteHostPlanV2).toHaveBeenCalledTimes(1);
    expect(deleteHostPlanV2.mock.calls[0][2]).toBe('p1');
    expect(saveHostPlanV2).not.toHaveBeenCalled();
    view.unmount();
  });

  it('内容没变（键顺序不同也算出没变）：一次请求都不发', async () => {
    const original = plan();
    /* 键顺序被打乱，但语义完全一样：不能因此多发一次保存 */
    const reordered = {
      createdAt: 1, svids: '1001', repgsz: 1, totsmp: 100, dsper: 1000, trid: 1,
      name: '方案A', id: 'p1',
    } as TracePlan;
    const view = await mount([original]);
    actSync(() => view.result.current[1](() => [reordered]));
    await flush();

    expect(saveHostPlanV2).not.toHaveBeenCalled();
    expect(deleteHostPlanV2).not.toHaveBeenCalled();
    view.unmount();
  });

  it('先 POST 再 DELETE：改名与删除同时发生时顺序不能反', async () => {
    const view = await mount([plan(), plan({ id: 'p2', name: '方案二' })]);
    actSync(() => view.result.current[1]((previous) => previous
      .filter((item) => item.id !== 'p2')
      .map((item) => ({ ...item, name: '改名了' }))));
    await flush();

    expect(saveHostPlanV2).toHaveBeenCalledTimes(1);
    expect(deleteHostPlanV2).toHaveBeenCalledTimes(1);
    /* vi 的调用记录按发生顺序排在同一个数组里：POST 必须排在 DELETE 前面 */
    expect(saveHostPlanV2.mock.invocationCallOrder[0])
      .toBeLessThan(deleteHostPlanV2.mock.invocationCallOrder[0]);
    view.unmount();
  });

  it('首轮未返回时 loaded 为 false；返回后为 true', async () => {
    let resolve: (value: TracePlan[]) => void = () => undefined;
    listHostPlansV2.mockReturnValue(new Promise<TracePlan[]>((done) => { resolve = done; }));
    const view = renderHook(() => useTracePlans('host-1'));

    expect(view.result.current[2].loaded).toBe(false);
    await actAsync(async () => { resolve([plan()]); });
    expect(view.result.current[2].loaded).toBe(true);
    expect(view.result.current[2].error).toBe('');
    view.unmount();
  });

  it('首轮读取失败：error 有原因，loaded 仍转 true（表格走"读取失败"而不是骨架）', async () => {
    listHostPlansV2.mockRejectedValue(new Error('连接被拒绝'));
    const view = renderHook(() => useTracePlans('host-1'));
    await flush();

    expect(view.result.current[2].loaded).toBe(true);
    expect(view.result.current[2].error).toContain('连接被拒绝');
    view.unmount();
  });

  it('新增落库失败：本地列表退回原样，saveError 说清原因', async () => {
    saveHostPlanV2.mockRejectedValue(new Error('后端 500'));
    const view = await mount([plan()]);
    actSync(() => view.result.current[1]((previous) => [...previous, plan({ id: 'p2', name: '新方案' })]));
    await flush();

    /* 乐观更新先上屏，失败后这条新增必须被撤掉 */
    expect(view.result.current[0].map((item) => item.id)).toEqual(['p1']);
    expect(view.result.current[2].saveError).toContain('1 条新增/改动失败');
    expect(view.result.current[2].saveError).toContain('退回改动前');
    view.unmount();
  });

  it('改名落库失败：这一条退回旧名，其余成功的改动保留', async () => {
    const view = await mount([plan(), plan({ id: 'p2', name: '方案二' })]);
    /* 两条同时改名，只让 p1 的那次 POST 失败 */
    saveHostPlanV2.mockImplementation((_host: string, _kind: string, saved: TracePlan) => (
      saved.id === 'p1' ? Promise.reject(new Error('后端 500')) : Promise.resolve(undefined)
    ));
    actSync(() => view.result.current[1]((previous) => previous.map(
      (item) => ({ ...item, name: `${item.name}·改` }),
    )));
    await flush();

    const names = view.result.current[0].map((item) => `${item.id}:${item.name}`);
    expect(names).toEqual(['p1:方案A', 'p2:方案二·改']);
    expect(view.result.current[2].saveError).toContain('1 条新增/改动失败');
    view.unmount();
  });

  it('删除落库失败：删掉的那条按原位置放回来', async () => {
    deleteHostPlanV2.mockRejectedValue(new Error('后端 500'));
    const view = await mount([plan(), plan({ id: 'p2', name: '方案二' }), plan({ id: 'p3', name: '方案三' })]);
    actSync(() => view.result.current[1]((previous) => previous.filter((item) => item.id !== 'p2')));
    await flush();

    expect(view.result.current[0].map((item) => item.id)).toEqual(['p1', 'p2', 'p3']);
    expect(view.result.current[2].saveError).toContain('1 条删除失败');
    view.unmount();
  });

  it('落库成功后 saveError 清空', async () => {
    saveHostPlanV2.mockRejectedValueOnce(new Error('后端 500'));
    const view = await mount([]);
    actSync(() => view.result.current[1]((previous) => [...previous, plan()]));
    await flush();
    expect(view.result.current[2].saveError).not.toBe('');

    actSync(() => view.result.current[1]((previous) => [...previous, plan({ id: 'p2', name: '方案二' })]));
    await flush();
    expect(view.result.current[2].saveError).toBe('');
    view.unmount();
  });
});
