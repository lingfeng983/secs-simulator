// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { ConfigEditShell } from './ConfigEditShell';
import type { BackendController } from '../../state/useBackend';

/**
 * 配置外壳的加载 / 缺失态（P0-2 的回归）。
 *
 * <p>读盘期间草稿的 `text` 还是初值 ''，外壳以前不看 `status` 就直接解析空串，
 * 于是整段加载期都在显示「配置原文不是合法 JSON：Unexpected end of JSON input」。
 * 这里把三种"还没准备好"的状态分别钉死。</p>
 */

const VALID = JSON.stringify({
  session: { id: 'D1', port: 5000 },
  equipment: { name: 'ETCH-01', idSpace: {}, units: [] },
}, null, 2);

let seq = 0;
/** 每个用例独立配置名：草稿仓库是模块级单例，共用名字会串味。 */
function nameOf(): string {
  seq += 1;
  return `SHELL${seq}.json`;
}

/** 只实现外壳真正用到的那几个方法，其余按类型硬转。 */
function fakeBackend(readConfig: () => Promise<{ text: string; modifiedMs: number | null } | null>): BackendController {
  return {
    sessions: [{ id: 'S1', config: 'unused.json', state: 'OPEN' }],
    activeSession: 'S1',
    readConfig,
    validateConfig: async () => ({ valid: true, problems: [] }),
    saveConfigSections: async () => ({ status: 200, problems: [], changed: [], effect: 'hot', error: '', detail: '' }),
    applyConfigSections: async () => ({
      status: 200, effect: 'hot', changed: [], reset: [], preserved: [],
      plansKept: 0, pinsDropped: 0, error: '', detail: '',
    }),
    saveConfig: async () => ({ status: 200, problems: [] }),
    refreshConfigs: async () => undefined,
  } as unknown as BackendController;
}

afterEach(() => {
  cleanupComponents();
});

describe('ConfigEditShell 加载与缺失态', () => {
  it('读盘未返回时显示「正在读取配置…」，且不误报 JSON 错误', () => {
    const backend = fakeBackend(() => new Promise(() => { /* 永不 resolve */ }));
    const view = renderComponent(
      <ConfigEditShell backend={backend} panelId="p" title="结构配置" configName={nameOf()}>
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    expect(view.getByRole('status').textContent).toContain('正在读取配置');
    expect(view.container.textContent).not.toContain('不是合法 JSON');
    expect(view.container.textContent).not.toContain('表单内容');
    view.unmount();
  });

  it('读盘返回后渲染子内容', async () => {
    const backend = fakeBackend(async () => ({ text: VALID, modifiedMs: 1 }));
    const view = renderComponent(
      <ConfigEditShell backend={backend} panelId="p" title="结构配置" configName={nameOf()}>
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    expect(await view.findByText('表单内容')).toBeTruthy();
    expect(view.container.textContent).not.toContain('不是合法 JSON');
    view.unmount();
  });

  it('文件读不到时显示「读不到」，而不是 JSON 报错', async () => {
    const backend = fakeBackend(async () => null);
    const name = nameOf();
    const view = renderComponent(
      <ConfigEditShell backend={backend} panelId="p" title="结构配置" configName={name}>
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    expect(await view.findByText(new RegExp(`读不到 ${name}`))).toBeTruthy();
    expect(view.container.textContent).not.toContain('不是合法 JSON');
    view.unmount();
  });

  it('没有配置来源时仍是原来的说明，不显示加载态', () => {
    const backend = fakeBackend(async () => ({ text: VALID, modifiedMs: 1 }));
    const view = renderComponent(
      <ConfigEditShell backend={backend} panelId="p" title="结构配置" configName="">
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    expect(view.container.textContent).toContain('没有配置文件来源');
    expect(view.container.textContent).not.toContain('正在读取配置');
    view.unmount();
  });

  it('读到内容但原文真的坏了：仍然报 JSON 错误（这条兜底要留着）', async () => {
    const backend = fakeBackend(async () => ({ text: '{ 这不是 JSON', modifiedMs: 1 }));
    const view = renderComponent(
      <ConfigEditShell backend={backend} panelId="p" title="结构配置" configName={nameOf()}>
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    expect(await view.findByText(/配置原文不是合法 JSON/)).toBeTruthy();
    view.unmount();
  });
});

describe('ConfigEditShell 保存槽（W15b）', () => {
  it('footer 渲染在面板末尾，且拿得到 save / busy', async () => {
    const backend = fakeBackend(async () => ({ text: VALID, modifiedMs: 1 }));
    const view = renderComponent(
      <ConfigEditShell
        backend={backend}
        panelId="p"
        title="结构配置"
        configName={nameOf()}
        footer={({ busy }) => <button type="button" disabled={busy}>保存</button>}
      >
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    const save = await view.findByRole('button', { name: '保存' });
    /* 保存槽必须排在表单内容之后：它是"改完再点一次"的动作，不是页头动作 */
    const content = view.getByText('表单内容');
    expect(content.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    view.unmount();
  });

  it('不给 footer 时什么也不渲染（模板编辑器这类只读场景）', async () => {
    const backend = fakeBackend(async () => ({ text: VALID, modifiedMs: 1 }));
    const view = renderComponent(
      <ConfigEditShell backend={backend} panelId="p" title="结构配置" configName={nameOf()}>
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    await view.findByText('表单内容');
    expect(view.container.querySelector('.cfg-footer')).toBeNull();
    view.unmount();
  });

  it('原文坏掉时不渲染保存槽：没有可保存的东西', async () => {
    const backend = fakeBackend(async () => ({ text: '{ 坏了', modifiedMs: 1 }));
    const view = renderComponent(
      <ConfigEditShell
        backend={backend}
        panelId="p"
        title="结构配置"
        configName={nameOf()}
        footer={() => <button type="button">保存</button>}
      >
        {() => <p>表单内容</p>}
      </ConfigEditShell>,
    );

    await view.findByText(/配置原文不是合法 JSON/);
    expect(view.queryByRole('button', { name: '保存' })).toBeNull();
    view.unmount();
  });
});
