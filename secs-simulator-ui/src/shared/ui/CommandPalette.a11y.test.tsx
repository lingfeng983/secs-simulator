// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { CommandPalette } from './CommandPalette';
import type { CommandItem } from '../lib/command';

/**
 * 命令面板的列表框语义。
 *
 * <p>以前高亮只是 CSS 的 .active：DOM 焦点从头到尾没动过，
 * 读屏用户既不知道现在选中哪一条，也没法跟着高亮走。</p>
 */

const ITEMS: CommandItem[] = [
  { id: 'tab:workbench', label: '前往 设备清单', group: '跳转', run: () => undefined },
  { id: 'tab:hosts', label: '前往 主机清单', group: '跳转', run: () => undefined },
  { id: 'tab:audit', label: '前往 审计', group: '跳转', run: () => undefined },
];

afterEach(() => {
  cleanupComponents();
});

describe('CommandPalette 列表框', () => {
  it('结果是 listbox，每一条是 option', () => {
    renderComponent(
      <CommandPalette open items={ITEMS} onClose={() => undefined} />,
    );

    const list = screen.getByRole('listbox');
    expect(list).not.toBeNull();
    expect(screen.getAllByRole('option')).toHaveLength(3);
  });

  it('高亮项通过 aria-activedescendant 暴露出来', () => {
    renderComponent(
      <CommandPalette open items={ITEMS} onClose={() => undefined} />,
    );

    const input = screen.getByRole('combobox');
    const options = screen.getAllByRole('option');

    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(options[1].getAttribute('aria-selected')).toBe('false');
  });

  it('方向键移动高亮：aria-activedescendant 与 aria-selected 跟着走', async () => {
    const user = userEvent.setup();
    renderComponent(
      <CommandPalette open items={ITEMS} onClose={() => undefined} />,
    );

    const input = screen.getByRole('combobox');
    input.focus();
    const options = screen.getAllByRole('option');

    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(options[0].getAttribute('aria-selected')).toBe('false');

    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[2].id);

    /* 到底回到第一条 */
    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);

    await user.keyboard('{ArrowUp}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[2].id);
  });

  it('回车执行高亮的那一条', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const onClose = vi.fn();
    renderComponent(
      <CommandPalette
        open
        items={[{ id: 'tab:audit', label: '前往 审计', group: '跳转', run }]}
        onClose={onClose}
      />,
    );

    const input = screen.getByRole('combobox');
    input.focus();
    await user.keyboard('{Enter}');

    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });
});
