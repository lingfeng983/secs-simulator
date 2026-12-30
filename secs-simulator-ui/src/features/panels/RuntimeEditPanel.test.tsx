// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { RuntimeEditPanel } from './RuntimeEditPanel';
import type { BackendController } from '../../state/useBackend';
import type { PanelBaseProps } from './types';
import type { Catalog } from '../../api';

/**
 * 运行区·临时改动：设定 SVID 的值与新增/删除目录都只作用于当前运行。
 *
 * <p>这页和配置区的关键差别是"不用重启、也不改配置"：请求打的是 v2 运行时端点，
 * 提交后重新拉一次目录，界面上的"已设定"标记跟着后端走。</p>
 */

const CATALOG: Catalog = {
  ceids: [{ ceid: 1001, owner: 'unit-1', slot: 'STATUS', reports: [2001], source: 'local' }],
  reports: [{ rptid: 2001, owner: 'unit-1', slot: 'STATUS', svids: [3001], source: 'local' }],
  svids: [{ svid: 3001, owner: 'unit-1', slot: 'TEMP', type: 'F4', unit: '°C', pinned: false }],
};

const notifier = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  notify: vi.fn(),
  dismiss: () => undefined,
  dismissAll: () => undefined,
};

function makeBackend(client: Record<string, unknown>): BackendController {
  return { client, catalog: CATALOG } as unknown as BackendController;
}

function renderPanel(client: Record<string, unknown>) {
  const props: PanelBaseProps = {
    backend: makeBackend(client),
    notifier: notifier as never,
    preferences: {} as never,
    updatePreferences: () => undefined,
    goTo: () => undefined,
  };
  return renderComponent(<RuntimeEditPanel {...props} sessionId="dev-1" />);
}

afterEach(() => {
  cleanupComponents();
  vi.clearAllMocks();
});

describe('RuntimeEditPanel', () => {
  it('展示当前运行的 SVID，并按输入值设定', async () => {
    const user = userEvent.setup();
    const catalog = vi.fn(async () => CATALOG);
    const pinSvidValue = vi.fn(async () => 200);
    renderPanel({ catalog, pinSvidValue, unpinSvidValue: vi.fn(async () => 200) });

    await screen.findByText('TEMP');
    await user.click(screen.getByRole('button', { name: '设定值' }));
    await user.type(screen.getByLabelText('SVID 3001 的设定值'), '12.5');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(pinSvidValue).toHaveBeenCalledWith('dev-1', 3001, 12.5));
    /* 设定后重新拉目录，列表里的“已设定”才跟后端一致 */
    await waitFor(() => expect(catalog.mock.calls.length).toBeGreaterThan(1));
  });

  it('设定值不是数字时只提示，不发请求', async () => {
    const user = userEvent.setup();
    const pinSvidValue = vi.fn(async () => 200);
    renderPanel({ catalog: vi.fn(async () => CATALOG), pinSvidValue, unpinSvidValue: vi.fn() });

    await screen.findByText('TEMP');
    await user.click(screen.getByRole('button', { name: '设定值' }));
    await user.type(screen.getByLabelText('SVID 3001 的设定值'), 'abc');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(pinSvidValue).not.toHaveBeenCalled();
    expect(notifier.error).toHaveBeenCalled();
  });

  it('新增报告：编号与引用合法才提交，提交后重拉目录', async () => {
    const user = userEvent.setup();
    const catalog = vi.fn(async () => CATALOG);
    const addCatalogEntry = vi.fn(async () => 201);
    renderPanel({ catalog, addCatalogEntry, pinSvidValue: vi.fn(), unpinSvidValue: vi.fn() });

    await screen.findByText('TEMP');
    await user.click(screen.getByRole('button', { name: '报告' }));
    await user.click(screen.getByRole('button', { name: '＋ 新增报告' }));
    await user.type(screen.getByLabelText('编号'), '2002');
    await user.type(screen.getByLabelText('槽位'), 'STATUS');
    await user.type(screen.getByLabelText('引用的 SVID'), '3001, 3002');
    await user.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => expect(addCatalogEntry).toHaveBeenCalledWith('dev-1', 'report', {
      id: 2002,
      slot: 'STATUS',
      owner: '',
      svids: [3001, 3002],
    }));
  });

  it('删除要先确认，确认后才发请求', async () => {
    const user = userEvent.setup();
    const removeCatalogEntry = vi.fn(async () => 200);
    renderPanel({ catalog: vi.fn(async () => CATALOG), removeCatalogEntry, pinSvidValue: vi.fn(), unpinSvidValue: vi.fn() });

    await screen.findByText('TEMP');
    await user.click(screen.getAllByRole('button', { name: '删除' })[0]);
    expect(removeCatalogEntry).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole('button', { name: '删除' });
    await user.click(buttons[buttons.length - 1]);

    await waitFor(() => expect(removeCatalogEntry).toHaveBeenCalledWith('dev-1', 'svid', 3001));
  });
});
