// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { SubTabs, ZoneSwitch, subTabId, zoneTabId } from './zone';
import { Collapsible } from './Collapsible';
import { useState } from 'react';

/**
 * 两段式骨架的页签语义与键盘操作。
 *
 * <p>ARIA 的 tabs 模式：页签用 aria-controls 指向面板、面板用 aria-labelledby
 * 指回当前页签，方向键在组内移动焦点（roving tabindex，整组只占一个 Tab 停靠点）。
 * 以前只有 role="tab" 和 aria-selected，键盘用户在一排页签里只能用 Tab 一个个爬。</p>
 */

afterEach(() => {
  cleanupComponents();
});

describe('ZoneSwitch', () => {
  it('页签指向内容面板，方向键能换区', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderComponent(
      <ZoneSwitch zone="config" onChange={onChange} panelId="device-panel-1" />,
    );

    const config = screen.getByRole('tab', { name: /配置区/ });
    const runtime = screen.getByRole('tab', { name: /运行区/ });
    expect(config.getAttribute('aria-controls')).toBe('device-panel-1');
    expect(runtime.getAttribute('aria-controls')).toBe('device-panel-1');
    expect(config.id).toBe(zoneTabId('device-panel-1', 'config'));

    /* 整组页签在 Tab 序里只占一个停靠点 */
    expect(config.getAttribute('tabindex')).toBe('0');
    expect(runtime.getAttribute('tabindex')).toBe('-1');

    config.focus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenCalledWith('runtime');
  });

  it('换区以后方向键从新区继续走', async () => {
    const user = userEvent.setup();

    function Host(): JSX.Element {
      const [zone, setZone] = useState<'config' | 'runtime'>('config');
      return <ZoneSwitch zone={zone} onChange={setZone} panelId="device-panel-1" />;
    }

    renderComponent(<Host />);
    const config = screen.getByRole('tab', { name: /配置区/ });
    config.focus();

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /运行区/ }).getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: /配置区/ }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('SubTabs', () => {
  it('方向键在页签间移动，并把焦点带过去', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const pages = [
      { id: 'overview', label: '概览' },
      { id: 'connection', label: '连接配置' },
      { id: 'structure', label: '结构配置' },
    ];
    renderComponent(
      <SubTabs pages={pages} active="overview" onSelect={onSelect} panelId="device-panel-1" />,
    );

    const first = screen.getByRole('tab', { name: '概览' });
    const second = screen.getByRole('tab', { name: '连接配置' });
    expect(first.getAttribute('aria-controls')).toBe('device-panel-1');
    expect(second.id).toBe(subTabId('device-panel-1', 'connection'));

    first.focus();
    await user.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenCalledWith('connection');
    expect(document.activeElement).toBe(second);

    await user.keyboard('{End}');
    expect(onSelect).toHaveBeenCalledWith('structure');
    await user.keyboard('{Home}');
    expect(onSelect).toHaveBeenCalledWith('overview');
  });
});

describe('Collapsible', () => {
  it('收起时内容只是被藏起来：没保存的输入不丢', async () => {
    const user = userEvent.setup();
    renderComponent(
      <Collapsible title="设备常量" defaultOpen>
        <input aria-label="ECID" defaultValue="1001" />
      </Collapsible>,
    );

    const input = screen.getByRole('textbox', { name: 'ECID' });
    await user.clear(input);
    await user.type(input, '2002');

    await user.click(screen.getByRole('button', { name: /设备常量/ }));

    /* 收起：内容看不见了，但还留在 DOM 里（input 的值也还在） */
    const body = document.querySelector('.collapsible-body');
    expect(body?.hasAttribute('hidden')).toBe(true);
    const hidden = screen.getByRole('textbox', { name: 'ECID', hidden: true }) as HTMLInputElement;
    expect(hidden.value).toBe('2002');

    /* 再展开：值还在 */
    await user.click(screen.getByRole('button', { name: /设备常量/ }));
    expect((screen.getByRole('textbox', { name: 'ECID' }) as HTMLInputElement).value).toBe('2002');
  });
});
