// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent, type RenderComponentResult } from '../../test/renderComponent';
import { AuditPanel } from './AuditPanel';
import type { BackendController } from '../../state/useBackend';
import type { PanelBaseProps } from './types';
import type { AuditEntryView } from '../../api';

/**
 * 审计面板的「当前视图」计数。
 *
 * <p>导入 CSV 后表格显示的是导入的那几条，脚注却一直报服务端那份全量条数：
 * 用户看着"当前视图 120"、表里只有 3 行，以为导入没生效。</p>
 */

const ENTRIES: AuditEntryView[] = [
  { at: 3, actor: 'admin', role: 'admin', action: 'config-save', target: 'line1.json', detail: '保存配置' },
  { at: 2, actor: 'admin', role: 'admin', action: 'device-start', target: 'line1', detail: '启动设备' },
  { at: 1, actor: 'operator', role: 'operator', action: 'host-connect', target: 'host-1', detail: '连接主机' },
];

function makeBackend(): BackendController {
  return {
    health: { ok: true, version: 'test', mode: 'integrated', role: 'admin' },
    auditEntries: ENTRIES,
    auditOlder: [],
    auditFilter: { action: '', actor: '' },
    setAuditFilter: vi.fn().mockResolvedValue(undefined),
    auditError: '',
    loadAuditOlder: vi.fn().mockResolvedValue(undefined),
    sessions: [],
    configList: [],
    activeSession: '',
    client: null,
  } as unknown as BackendController;
}

const notifier = {
  toasts: [],
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  notify: vi.fn(),
  dismiss: () => undefined,
  dismissAll: () => undefined,
};

function renderAudit(): RenderComponentResult {
  const props: PanelBaseProps = {
    backend: makeBackend(),
    notifier: notifier as never,
    preferences: {} as never,
    updatePreferences: () => undefined,
    goTo: () => undefined,
  };
  return renderComponent(<AuditPanel {...props} />);
}

function footnote(): string {
  const node = document.querySelector('.panel-footnote');
  return node?.textContent ?? '';
}

afterEach(() => {
  cleanupComponents();
});

describe('AuditPanel 当前视图计数', () => {
  it('默认视图下，脚注说的是表格里的行数', () => {
    renderAudit();
    expect(footnote()).toContain('当前视图 3');
  });

  it('导入视图下，脚注跟着表格里的导入行数走', async () => {
    const user = userEvent.setup();
    const { container } = renderAudit();

    /* 直接触发导入：表格的 onImport 会把导入的行切成当前视图 */
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(['时间,操作者,角色,动作,目标,细节'], 'audit.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', {
      value: async () => '时间,操作者,角色,动作,目标,细节\n2026-01-01T00:00:00Z,admin,admin,config-save,line1.json,导入的一条',
    });
    await user.upload(input as HTMLInputElement, file);

    /* 导入视图只有 1 行，脚注必须说 1（不是服务端的 3） */
    expect(footnote()).toContain('当前视图 1');
    expect(footnote()).not.toContain('当前视图 3');
  });

  it('导入视图下过滤在本地生效：过滤框能点就能筛，不用猜', async () => {
    const user = userEvent.setup();
    const backend = makeBackend();
    /* 过滤是真的生效在导入视图上：setAuditFilter 要真的改到后端那份过滤条件 */
    backend.setAuditFilter = vi.fn(async (next: { action: string; actor: string }) => {
      backend.auditFilter = next;
    }) as unknown as BackendController['setAuditFilter'];
    const props: PanelBaseProps = {
      backend,
      notifier: notifier as never,
      preferences: {} as never,
      updatePreferences: () => undefined,
      goTo: () => undefined,
    };
    const { container, rerender } = renderComponent(<AuditPanel {...props} />);

    /* 先导入两条 */
    const input = container.querySelector('input[type="file"]');
    const file = new File(['时间,操作者,角色,动作,目标,细节'], 'audit.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', {
      value: async () => [
        '时间,操作者,角色,动作,目标,细节',
        '2026-01-01T00:00:00Z,admin,admin,config-save,line1.json,导入的一条',
        '2026-01-02T00:00:00Z,admin,admin,device-start,line1,导入的另一条',
      ].join('\n'),
    });
    await user.upload(input as HTMLInputElement, file);
    expect(footnote()).toContain('当前视图 2');

    /* 动作精确过滤：导入视图下要在本地把另一条筛掉 */
    await user.type(screen.getByLabelText('按动作过滤'), 'config-save');
    await user.click(screen.getByRole('button', { name: '过滤' }));
    /* 真实界面里 setAuditFilter 会触发父级重渲染；这里手动补一次 */
    rerender(<AuditPanel {...props} />);

    expect(footnote()).toContain('当前视图 1');
    expect(screen.queryByText('device-start')).toBeNull();
    expect(screen.getByText('config-save')).not.toBeNull();
  });

  it('导入失败不再弹系统框，改成表内提示 + toast', async () => {
    const user = userEvent.setup();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const { container } = renderAudit();

    const input = container.querySelector('input[type="file"]');
    const file = new File(['坏文件'], 'audit.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => '坏文件' });
    await user.upload(input as HTMLInputElement, file);

    expect(alertSpy).not.toHaveBeenCalled();
    expect(notifier.error).toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('导入失败');
    alertSpy.mockRestore();
  });
});
