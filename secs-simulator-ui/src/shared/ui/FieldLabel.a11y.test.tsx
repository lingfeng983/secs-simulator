// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { FieldRow } from './FieldLabel';

/**
 * 字段说明要读得到，且不能混进控件的名字里。
 *
 * <p>以前说明气泡标着 aria-hidden：读屏谁都读不到；
 * 把它放出来以后又不能让它混进控件的名字，
 * 所以标题文字与说明气泡各有一个 id：名字取标题，说明取气泡。</p>
 */

afterEach(() => {
  cleanupComponents();
});

describe('FieldRow 字段说明', () => {
  it('控件通过 aria-describedby 引用说明气泡，气泡不再被藏起来', () => {
    renderComponent(
      <FieldRow label="设备名称" help="名称同时用作配置文件名与会话 id。">
        <input aria-label="设备名称" />
      </FieldRow>,
    );

    const input = screen.getByRole('textbox', { name: '设备名称' });
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).not.toBeNull();

    const tip = document.getElementById(describedBy as string);
    expect(tip).not.toBeNull();
    expect(tip?.getAttribute('role')).toBe('tooltip');
    expect(tip?.getAttribute('aria-hidden')).toBeNull();
    expect(tip?.textContent).toBe('名称同时用作配置文件名与会话 id。');
  });

  it('名字只取标题文字：说明不会变成控件名字的一部分', () => {
    renderComponent(
      <FieldRow label="设备名称" help="名称同时用作配置文件名与会话 id。">
        <input />
      </FieldRow>,
    );

    /* 名字按完整字符串精确匹配：说明那段混进名字就找不到了 */
    const input = screen.getByRole('textbox', { name: '设备名称' });
    const labelledBy = input.getAttribute('aria-labelledby');
    expect(labelledBy).not.toBeNull();
    const title = document.getElementById(labelledBy as string);
    expect(title?.textContent).toBe('设备名称');
    /* 标题文字里没有说明那段 */
    expect(title?.textContent).not.toContain('会话 id');
  });

  it('label 本身不挂 aria-labelledby：按标签文字定位时只会命中控件', () => {
    renderComponent(
      <FieldRow label="设备名称" help="名称同时用作配置文件名与会话 id。">
        <input />
      </FieldRow>,
    );

    /* label 挂了 aria-labelledby 的话，它自己也会被算成"标签文字是设备名称"的元素，
       按标签定位的脚本就会同时命中 label 和 input（strict mode 冲突）。 */
    const label = document.querySelector('label.field');
    expect(label?.getAttribute('aria-labelledby')).toBeNull();
    expect(label?.getAttribute('aria-label')).toBeNull();
  });

  it('控件自带 aria-label 时不叠 aria-labelledby：那个名字更具体', () => {
    renderComponent(
      <FieldRow label="数量" help="一次创建的台数。">
        <input aria-label="批量数量" />
      </FieldRow>,
    );

    const input = screen.getByRole('textbox', { name: '批量数量' });
    expect(input.getAttribute('aria-labelledby')).toBeNull();
  });

  it('控件包在 span 里（勾选行）时，说明挂到真正的 input 上', () => {
    renderComponent(
      <FieldRow label="立即启动" help="勾选后创建即启动会话。">
        <span className="check-inline">
          <input type="checkbox" aria-label="立即启动设备" />
          创建后立即启动
        </span>
      </FieldRow>,
    );

    const input = screen.getByRole('checkbox', { name: '立即启动设备' });
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy as string)?.textContent).toBe('勾选后创建即启动会话。');
  });
});
