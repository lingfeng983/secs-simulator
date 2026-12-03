// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { DataTable, type Column } from './DataTable';

/**
 * DataTable 的无障碍与键盘契约。
 *
 * <p>这些用例以前一个都测不出来：项目的组件测试都是
 * {@code renderToStaticMarkup} 的静态渲染，effect 不跑、事件不触发，
 * 于是"表头不是列头了""行只有鼠标能点"这类问题一直留到今天。</p>
 */

interface Row {
  id: string;
  count: number;
  picked: boolean;
}

const ROWS: Row[] = [
  { id: 'beta', count: 2, picked: false },
  { id: 'alpha', count: 10, picked: false },
];

const COLUMNS: Column<Row>[] = [
  { key: 'id', header: '标识', sortValue: (row) => row.id },
  { key: 'count', header: '计数', sortValue: (row) => row.count },
];

afterEach(() => {
  cleanupComponents();
});

describe('DataTable 表头语义', () => {
  it('可排序表头仍然是列头，排序动作交给真正的按钮', () => {
    renderComponent(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />,
    );

    const header = screen.getByRole('columnheader', { name: /标识/ });
    /* <th> 不能再声明 role="button"：那会顶掉隐式的 columnheader，
       读屏就不再把这一行当表头念，aria-sort 也跟着失效。 */
    expect(header.getAttribute('role')).toBeNull();
    expect(header.tagName).toBe('TH');
    expect(header.getAttribute('aria-sort')).toBe('none');

    /* 排序动作在一个真正的 <button> 上 */
    const sortButton = screen.getByRole('button', { name: /标识/ });
    expect(sortButton.tagName).toBe('BUTTON');
    expect(header.contains(sortButton)).toBe(true);
  });

  it('点排序按钮真的排了序，aria-sort 跟着变', async () => {
    const user = userEvent.setup();
    renderComponent(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />,
    );

    await user.click(screen.getByRole('button', { name: /标识/ }));

    const header = screen.getByRole('columnheader', { name: /标识/ });
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    const cells = screen.getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells[0]).toBe('alpha');
  });
});

describe('DataTable 整行可点', () => {
  it('行能被键盘走到，回车/空格都能下钻', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    renderComponent(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} onRowClick={onRowClick} />,
    );

    const row = screen.getAllByRole('row')[1];
    expect(row.getAttribute('tabindex')).toBe('0');

    row.focus();
    expect(document.activeElement).toBe(row);

    await user.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);

    await user.keyboard(' ');
    expect(onRowClick).toHaveBeenCalledTimes(2);
  });

  it('行里的复选框按回车不会连带触发整行的下钻', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onPick = vi.fn();
    renderComponent(
      <DataTable
        columns={[
          {
            key: 'pick',
            header: '选择',
            render: (row) => (
              <input
                type="checkbox"
                aria-label={`选择 ${row.id}`}
                checked={row.picked}
                onChange={() => onPick(row.id)}
              />
            ),
          },
          ...COLUMNS,
        ]}
        rows={ROWS}
        rowKey={(row) => row.id}
        onRowClick={onRowClick}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: '选择 beta' });
    checkbox.focus();

    /* 回车在复选框上不勾选（HTML 里勾选框只认空格），
       但关键是：它更不能连带把整行当成"激活"而去下钻。 */
    await user.keyboard('{Enter}');
    expect(onRowClick).not.toHaveBeenCalled();

    /* 空格勾选复选框：勾选这一格只勾这一格 */
    await user.keyboard(' ');
    expect(onPick).toHaveBeenCalledWith('beta');
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('点行里的按钮不会连带触发整行的下钻', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onDelete = vi.fn();
    renderComponent(
      <DataTable
        columns={[
          ...COLUMNS,
          {
            key: 'ops',
            header: '操作',
            render: (row) => (
              <button type="button" onClick={() => onDelete(row.id)}>删除</button>
            ),
          },
        ]}
        rows={ROWS}
        rowKey={(row) => row.id}
        onRowClick={onRowClick}
      />,
    );

    await user.click(screen.getAllByRole('button', { name: '删除' })[0]);

    expect(onDelete).toHaveBeenCalledWith('beta');
    expect(onRowClick).not.toHaveBeenCalled();
  });
});

describe('DataTable 导入失败', () => {
  it('不再弹系统框：表内给一条提示，并交给调用方', async () => {
    const user = userEvent.setup();
    const onImportError = vi.fn();
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const { container } = renderComponent(
      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(row) => row.id}
        onImport={() => {
          throw new Error('CSV 没有数据行');
        }}
        onImportError={onImportError}
      />,
    );

    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(['a,b\n1,2'], 'x.csv', { type: 'text/csv' });
    /* jsdom 的 File 没有 text()：补一个，让导入走到真正的解析 */
    Object.defineProperty(file, 'text', { value: async () => 'a,b\n1,2' });
    await user.upload(input as HTMLInputElement, file);

    expect(alertSpy).not.toHaveBeenCalled();
    expect(onImportError).toHaveBeenCalledWith('CSV 没有数据行');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('导入失败');
    expect(alert.textContent).toContain('CSV 没有数据行');
    alertSpy.mockRestore();
  });
});
