import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { deviceOpsColumns } from './deviceOpsColumns';
import type { DeviceRow } from './deviceOpsRows';
import type { BackendController } from '../../state/useBackend';

/**
 * 「他人编辑中」标记：按配置名对得上，没有就什么都不显示。
 *
 * <p>标记是协作提示而不是锁（ADR-0023）。"剔掉自己的声明"在面板里做（要读本机署名），
 * 这里锁的是这一层自己的两件事：配置名怎么对（大小写与 {@code .json} 后缀都规整掉），
 * 以及没有配置来源的外部会话不该凭空出现标记。</p>
 */
function row(config: string): DeviceRow {
  return {
    id: 'ses_1',
    state: 'OPEN',
    controlState: 'ONLINE',
    hasPeer: true,
    device: 'DEMO-ETCH',
    config,
    units: 1,
    lastError: '',
    counters: {},
    port: 5000,
    hostSim: false,
    msgsPerMin: 0,
    s6f11PerMin: 0,
    lastEventAt: 0,
    activeAlarms: 0,
  } as DeviceRow;
}

function renderDeviceCell(target: DeviceRow, editingByDevice?: Record<string, string[]>): string {
  const columns = deviceOpsColumns({
    backend: {} as BackendController,
    visible: [],
    selected: new Set<string>(),
    setSelected: () => undefined,
    allSelected: false,
    someSelected: false,
    onStop: () => undefined,
    onDelete: () => undefined,
    onDiagnose: () => undefined,
    editingByDevice,
  });
  const deviceColumn = columns.find((column) => column.key === 'device');
  if (deviceColumn === undefined || deviceColumn.render === undefined) {
    throw new Error('设备列不见了');
  }
  return renderToStaticMarkup(<>{deviceColumn.render(target)}</>);
}

describe('deviceOpsColumns · 他人编辑中', () => {
  it('有别人在编辑时给出标记与名字', () => {
    const html = renderDeviceCell(row('demo-etch.json'), { 'demo-etch': ['张三', '李四'] });

    expect(html).toContain('他人编辑中：张三、李四');
  });

  it('没人编辑时不显示标记', () => {
    expect(renderDeviceCell(row('demo-etch.json'), {})).not.toContain('他人编辑中');
    expect(renderDeviceCell(row('demo-etch.json'))).not.toContain('他人编辑中');
  });

  it('按配置名对得上（大小写与 .json 后缀都规整掉）', () => {
    expect(renderDeviceCell(row('Demo-Etch.JSON'), { 'demo-etch': ['张三'] })).toContain('他人编辑中');
  });

  it('没有配置来源的外部会话不显示标记', () => {
    const external = { ...row('demo-etch.json'), config: undefined } as DeviceRow;

    expect(renderDeviceCell(external, { 'demo-etch': ['张三'] })).not.toContain('他人编辑中');
  });
});
