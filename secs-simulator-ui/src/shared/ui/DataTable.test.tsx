import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DataTable, type Column } from './DataTable';

interface Row {
  id: string;
  count: number;
}

const ROWS: Row[] = [
  { id: 'beta', count: 2 },
  { id: 'alpha', count: 10 },
];

const COLUMNS: Column<Row>[] = [
  { key: 'id', header: '标识', sortValue: (row) => row.id },
  { key: 'count', header: '计数', sortValue: (row) => row.count },
];

describe('DataTable', () => {
  it('renders a header per column and a row per record', () => {
    const html = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />,
    );

    expect(html).toContain('标识');
    expect(html).toContain('计数');
    expect(html).toContain('beta');
    expect(html).toContain('alpha');
  });

  it('shows the empty state when there is nothing to show', () => {
    const html = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={[]} rowKey={(row) => row.id} emptyText="什么都没有" />,
    );

    expect(html).toContain('什么都没有');
    expect(html).not.toContain('beta');
  });

  it('marks sortable columns so users can tell they can sort', () => {
    const html = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />,
    );

    expect(html).toContain('sortable');
  });

  it('falls back to the sort value when a column has no custom renderer', () => {
    const html = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />,
    );

    expect(html).toContain('>10<');
  });

  it('renders the search box only when a placeholder is given', () => {
    const withSearch = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} searchPlaceholder="搜索" />,
    );
    const withoutSearch = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} />,
    );

    expect(withSearch).toContain('type="search"');
    expect(withoutSearch).not.toContain('type="search"');
  });

  it('首轮未返回时渲染骨架，不显示空态（"暂无数据 + 0 条"此时是谎话）', () => {
    const html = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={[]} rowKey={(row) => row.id} emptyText="什么都没有" loading />,
    );

    expect(html).toContain('skeleton-row');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('什么都没有');
  });

  it('已经有行时 loading 不显示骨架（轮询刷新不能闪）', () => {
    const html = renderToStaticMarkup(
      <DataTable columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} loading />,
    );

    expect(html).not.toContain('skeleton-row');
    expect(html).toContain('beta');
  });

  it('读取失败时显示原因与「重试」按钮', () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={COLUMNS}
        rows={[]}
        rowKey={(row) => row.id}
        error={{ message: '读不到设备清单：连接被拒绝', onRetry: () => undefined }}
      />,
    );

    expect(html).toContain('读不到设备清单：连接被拒绝');
    expect(html).toContain('重试');
    expect(html).not.toContain('暂无数据');
  });

  it('空态可以拆成标题 + 说明 + 按钮', () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={COLUMNS}
        rows={[]}
        rowKey={(row) => row.id}
        emptyTitle="还没有设备常量"
        emptyHint="新建一条后，表格里就能改它的值。"
        emptyAction={<button type="button">新建常量</button>}
      />,
    );

    expect(html).toContain('还没有设备常量');
    expect(html).toContain('新建一条后，表格里就能改它的值。');
    expect(html).toContain('新建常量');
    expect(html).not.toContain('暂无数据');
  });
});
