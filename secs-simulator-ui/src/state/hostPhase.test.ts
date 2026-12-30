import { describe, expect, it } from 'vitest';
import { hostPhaseLabel, hostPhaseLabelFor, hostPhaseTone, hostPhaseToneFor } from './useHostsV2';

describe('主机状态文案与色调', () => {
  it('基础四态各自对应中文', () => {
    expect(hostPhaseLabel('CONNECTED')).toBe('已连接');
    expect(hostPhaseLabel('CONNECTING')).toBe('连接中');
    expect(hostPhaseLabel('DISCONNECTED')).toBe('未连接');
    expect(hostPhaseLabel('FAILED')).toBe('连接失败');
    expect(hostPhaseTone('CONNECTED')).toBe('ok');
    expect(hostPhaseTone('FAILED')).toBe('danger');
    expect(hostPhaseTone('DISCONNECTED')).toBe('muted');
  });

  it('FAILED 只有开了自动重连或已有重试次数才叫「重连中」，否则如实叫「连接失败」', () => {
    expect(hostPhaseLabelFor({ phase: 'FAILED', autoReconnect: false, retryCount: 0 })).toBe('连接失败');
    expect(hostPhaseLabelFor({ phase: 'FAILED' })).toBe('连接失败');
    expect(hostPhaseLabelFor({ phase: 'FAILED', autoReconnect: true, retryCount: 0 })).toBe('重连中');
    expect(hostPhaseLabelFor({ phase: 'FAILED', autoReconnect: false, retryCount: 2 })).toBe('重连中');
    expect(hostPhaseLabelFor({ phase: 'CONNECTED', autoReconnect: true, retryCount: 1 })).toBe('已连接');
    expect(hostPhaseToneFor({ phase: 'FAILED', autoReconnect: true })).toBe('danger');
  });
});
