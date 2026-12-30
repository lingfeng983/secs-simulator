import { describe, expect, it } from 'vitest';
import { diagnose, type DiagnosisInput } from './connectionDiagnosis';

/**
 * 连接诊断：四步的顺序与判据。
 *
 * <p>每一步卡住时的动作必须对得上——「启动」「重新监听」「去主机清单」「上线」
 * 各自对应一种卡点，给错了用户会点一个没用的按钮。</p>
 */
function input(overrides: Partial<DiagnosisInput> = {}): DiagnosisInput {
  return {
    hasSession: true,
    state: 'OPEN',
    phase: 'CONNECTED',
    controlState: 'ONLINE',
    hasPeer: true,
    lastError: '',
    port: 5000,
    deviceId: 10,
    ...overrides,
  };
}

describe('diagnose', () => {
  it('从来没启动过：卡在第一步，后面几步都还轮不到', () => {
    const steps = diagnose(input({ hasSession: false, state: '', phase: '', controlState: '', hasPeer: false }));

    expect(steps.map((step) => step.status)).toEqual(['fail', 'wait', 'wait', 'wait']);
    expect(steps[0].action).toBe('start');
    expect(steps[0].detail).toBe('设备还没有启动');
  });

  it('会话在但没在跑：第一步给出当前状态与启动动作', () => {
    const steps = diagnose(input({ state: 'DISCONNECTED', phase: 'DISCONNECTED', controlState: '', hasPeer: false }));

    expect(steps[0].status).toBe('fail');
    expect(steps[0].detail).toContain('已断开');
    expect(steps[0].action).toBe('start');
  });

  it('设备在跑但端口没在监听：卡在第二步，给「重新监听」', () => {
    const steps = diagnose(input({ phase: 'STOPPED', controlState: '', hasPeer: false }));

    expect(steps[0].status).toBe('ok');
    expect(steps[1].status).toBe('fail');
    expect(steps[1].action).toBe('relisten');
    expect(steps[2].status).toBe('wait');
  });

  it('端口绑定失败：把原因和端口一起说出来', () => {
    const steps = diagnose(input({ phase: 'FAILED', controlState: '', hasPeer: false, lastError: 'Address already in use' }));

    expect(steps[1].detail).toContain('5000');
    expect(steps[1].detail).toContain('Address already in use');
    expect(steps[1].next).toContain('重新监听');
  });

  it('端口在监听但主机没连：卡在第三步，给「去主机清单」并带上端口与设备编号', () => {
    const steps = diagnose(input({ phase: 'LISTENING', controlState: 'OFFLINE', hasPeer: false }));

    expect(steps[1].status).toBe('ok');
    expect(steps[2].status).toBe('fail');
    expect(steps[2].action).toBe('hosts');
    expect(steps[2].next).toContain('5000');
    expect(steps[2].next).toContain('设备编号 10');
    expect(steps[3].status).toBe('wait');
  });

  it('主机连上但设备没上线：卡在第四步，给「上线」', () => {
    const steps = diagnose(input({ controlState: 'COMMUNICATING' }));

    expect(steps[2].status).toBe('ok');
    expect(steps[3].status).toBe('fail');
    expect(steps[3].action).toBe('online');
  });

  it('四步全通', () => {
    const steps = diagnose(input());

    expect(steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(steps.every((step) => step.action === '')).toBe(true);
  });

  it('读不到设备编号时第三步不提这一项', () => {
    const steps = diagnose(input({ phase: 'LISTENING', controlState: 'OFFLINE', hasPeer: false, deviceId: 0 }));

    expect(steps[2].next).not.toContain('设备编号');
  });
});

describe('diagnose 徽标与故障底色标记', () => {
  it('正常步徽标为正常，等待步为待前置项完成，单纯未启动不算故障红卡，真失败才是卡在这里', () => {
    const offline = diagnose(input({ state: 'CLOSED', phase: 'STOPPED', controlState: 'OFFLINE', hasPeer: false }));
    expect(offline[0].badge).toBe('未启动');
    expect(offline[0].fault).toBe(false);
    expect(offline[1].badge).toBe('待前置项完成');
    expect(offline[1].fault).toBe(false);

    const healthy = diagnose(input());
    expect(healthy.map((s) => s.badge)).toEqual(['正常', '正常', '正常', '正常']);
    expect(healthy.every((s) => !s.fault)).toBe(true);

    const failed = diagnose(input({ phase: 'FAILED', controlState: '', hasPeer: false, lastError: 'Address already in use' }));
    expect(failed[1].badge).toBe('卡在这里');
    expect(failed[1].fault).toBe(true);
  });
});
