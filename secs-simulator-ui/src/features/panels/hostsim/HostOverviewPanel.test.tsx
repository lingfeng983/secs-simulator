// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../../test/renderComponent';
import { HostOverviewPanel } from './HostOverviewPanel';
import type { HostV2 } from '../../../api';
import type { HostsV2State } from '../../../state/useHostsV2';

/** 主机概览表单的协议选择（SECS-I over TCP）。 */

function host(overrides: Partial<HostV2> = {}): HostV2 {
  return {
    id: 'host-1',
    name: '主机一',
    phase: 'DISCONNECTED',
    open: false,
    target: '127.0.0.1:5000',
    port: 5000,
    deviceId: 0,
    autoReconnect: false,
    retryCount: 0,
    nextRetryAt: 0,
    settingRevision: 1,
    appliedRevision: 1,
    protocol: 'hsms-ss',
    ...overrides,
  };
}

function hostsStub(item: HostV2) {
  const saveSettings = vi.fn(async () => ({
    changed: ['target'] as Array<'name' | 'target'>,
    needsReconnect: false,
    settingRevision: 2,
    appliedRevision: 1,
  }));
  return {
    stub: {
      find: () => item,
      saveSettings,
      apply: vi.fn(async () => undefined),
      templates: [],
      hosts: [item],
    } as unknown as HostsV2State,
    saveSettings,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  /* 面板里的方案库 hooks 会去拉接口；这里只验表单，让请求一直挂着（不产生异步状态更新） */
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));
});

afterEach(() => {
  cleanupComponents();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('HostOverviewPanel 协议选择', () => {
  it('协议下拉跟随主机当前协议', () => {
    const item = host({ protocol: 'secs1-tcp' });
    const { stub } = hostsStub(item);

    renderComponent(
      <HostOverviewPanel hostId={item.id} hosts={stub} readOnly={false} client={null} />,
    );

    expect((screen.getByLabelText('协议') as HTMLSelectElement).value).toBe('secs1-tcp');
  });

  it('改成 SECS-I 后保存带上 protocol', async () => {
    const user = userEvent.setup();
    const item = host();
    const { stub, saveSettings } = hostsStub(item);

    renderComponent(
      <HostOverviewPanel hostId={item.id} hosts={stub} readOnly={false} client={null} />,
    );

    const select = screen.getByLabelText('协议') as HTMLSelectElement;
    expect(select.value).toBe('hsms-ss');
    /* 只改协议没改地址/端口/Device ID：保存按钮也要可用 */
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.selectOptions(select, 'secs1-tcp');
    expect(save.disabled).toBe(false);

    await user.click(save);
    expect(saveSettings).toHaveBeenCalledWith('host-1', {
      name: '主机一',
      host: '127.0.0.1',
      port: 5000,
      deviceId: 0,
      protocol: 'secs1-tcp',
    });
  });
});
