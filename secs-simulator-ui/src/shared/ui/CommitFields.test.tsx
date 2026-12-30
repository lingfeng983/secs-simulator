// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { NumberField, TextField } from './CommitFields';

afterEach(() => {
  cleanupComponents();
});

describe('CommitFields · Ctrl+S 先提交未失焦草稿', () => {
  it('TextField 聚焦未失焦时按 Ctrl+S 也会先提交新值', async () => {
    const onCommit = vi.fn();
    renderComponent(<TextField value="旧名" onCommit={onCommit} />);
    const input = screen.getByRole('textbox');
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, '新名字');
    expect(onCommit).not.toHaveBeenCalled();

    await userEvent.keyboard('{Control>}s{/Control}');
    expect(onCommit).toHaveBeenCalledWith('新名字');
  });

  it('TextField 空值按 Ctrl+S 不提交并标红', async () => {
    const onCommit = vi.fn();
    renderComponent(<TextField value="原值" onCommit={onCommit} />);
    const input = screen.getByRole('textbox');
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.keyboard('{Control>}s{/Control}');
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('NumberField 按 Ctrl+S 提交合法数字，非法值标红不提交', async () => {
    const onCommit = vi.fn();
    renderComponent(<NumberField value={10} integer onCommit={onCommit} />);
    const input = screen.getByRole('spinbutton');
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, '250');
    await userEvent.keyboard('{Control>}s{/Control}');
    expect(onCommit).toHaveBeenCalledWith(250);

    onCommit.mockClear();
    await userEvent.clear(input);
    await userEvent.type(input, '3.5');
    await userEvent.keyboard('{Meta>}s{/Meta}');
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
});
