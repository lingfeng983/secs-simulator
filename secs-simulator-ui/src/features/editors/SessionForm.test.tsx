// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { SessionForm } from './ConfigFormEditor';
import type { Edit } from './ConfigFormParts';
import { editDocument, type JsonObject } from './templateConfig';

/**
 * 会话表单的协议选择（SECS-I over TCP）。
 *
 * <p>协议键缺省不写（后端按 HSMS-SS 处理）；切回默认值时要把键删掉，
 * 否则配置文件里会留下无意义的 {@code "protocol": "hsms-ss"}。</p>
 */

function renderSession(initial: JsonObject) {
  let text = JSON.stringify({ session: initial });

  function Wrapper(): JSX.Element {
    const [root, setRoot] = useState<JsonObject>({ session: initial });
    const edit: Edit = (mutate) => {
      const result = editDocument(JSON.stringify(root), mutate);
      if (!result.ok) {
        return;
      }
      text = result.text;
      setRoot(JSON.parse(result.text) as JsonObject);
    };
    return <SessionForm root={root} edit={edit} />;
  }

  const view = renderComponent(<Wrapper />);
  return {
    view,
    session: () => (JSON.parse(text) as { session: JsonObject }).session,
  };
}

afterEach(() => {
  cleanupComponents();
});

describe('SessionForm 协议选择', () => {
  it('默认是 HSMS-SS：端口标签写 HSMS，不显示 SECS-I 参数区', () => {
    renderSession({ id: 'dev-1', passive: true, port: 5010, deviceId: 10 });

    const select = screen.getByLabelText('协议') as HTMLSelectElement;
    expect(select.value).toBe('hsms-ss');
    expect(screen.getByText('HSMS 端口')).toBeTruthy();
    expect(screen.queryByText('SECS-I 端口')).toBeNull();
    expect(screen.queryByText(/SECS-I 参数/)).toBeNull();
  });

  it('切到 SECS-I 写入 protocol 并显示参数区；切回默认删键', async () => {
    const user = userEvent.setup();
    const { session } = renderSession({ id: 'dev-1', passive: true, port: 5010, deviceId: 10 });

    await user.selectOptions(screen.getByLabelText('协议'), 'secs1-tcp');
    expect(session().protocol).toBe('secs1-tcp');
    expect(screen.getByText('SECS-I 端口')).toBeTruthy();
    expect(screen.getByText(/SECS-I 参数/)).toBeTruthy();
    expect(screen.getByLabelText(/T1 字符间/)).toBeTruthy();
    expect(screen.getByLabelText(/T2 协议超时/)).toBeTruthy();
    expect(screen.getByLabelText(/T4 分块间/)).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('协议'), 'hsms-ss');
    expect('protocol' in session()).toBe(false);
    expect(screen.getByText('HSMS 端口')).toBeTruthy();
  });

  it('SECS-I 参数写进 session.secs1：主从位、重试次数、超时；清空回默认删键', async () => {
    const user = userEvent.setup();
    const { session } = renderSession({
      id: 'dev-1',
      passive: true,
      port: 5010,
      deviceId: 10,
      protocol: 'secs1-tcp',
      secs1: { master: false, retry: 5, t1: 0.5 },
    });

    /* 主从位：取消勾选写 false；再勾回默认（主站）时把键删掉 */
    const master = screen.getByLabelText('主从模式') as HTMLInputElement;
    expect(master.checked).toBe(false);
    await user.click(master);
    expect(session().secs1).toEqual({ retry: 5, t1: 0.5 });

    /* 重试次数：清空失焦 → 删键，其余参数保留 */
    const retry = screen.getByLabelText(/重试次数/) as HTMLInputElement;
    expect(retry.value).toBe('5');
    await user.clear(retry);
    await user.tab();
    expect(session().secs1).toEqual({ t1: 0.5 });

    /* 最后一个参数也清空 → 整个 secs1 键删掉，交给后端默认 */
    const t1 = screen.getByLabelText(/T1 字符间/) as HTMLInputElement;
    await user.clear(t1);
    await user.tab();
    expect('secs1' in session()).toBe(false);
  });

  it('SECS-I 下只保留回复超时 T3，不显示 HSMS 专属的 T5–T8', () => {
    renderSession({ id: 'dev-1', passive: true, port: 5010, deviceId: 10, protocol: 'secs1-tcp' });

    expect(screen.getByText('回复超时（秒，留空用协议默认）')).toBeTruthy();
    expect(screen.getByLabelText(/T3 回复/)).toBeTruthy();
    expect(screen.queryByLabelText(/T5 重连/)).toBeNull();
    expect(screen.queryByLabelText(/T8 字符间/)).toBeNull();
  });
});
