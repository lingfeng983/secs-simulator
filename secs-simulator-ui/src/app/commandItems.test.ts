import { describe, expect, it, vi } from 'vitest';
import { buildCommandItems, type CommandItemsDeps } from './commandItems';
import type { SessionSummary } from '../api';
import type { HostV2 } from '../api/hostsV2';

function deps(overrides: Partial<CommandItemsDeps> = {}): CommandItemsDeps {
  return {
    sessions: [
      { id: '01JXYZABCDEFGHIJKLMNOPQR', device: 'ETCH-01', config: 'etch-01.json', state: 'CLOSED', controlState: 'OFFLINE' } as SessionSummary,
    ],
    hosts: [
      { id: 'h1', name: 'host-1', phase: 'FAILED', autoReconnect: false, retryCount: 0 } as HostV2,
      { id: 'h2', name: 'host-2', phase: 'FAILED', autoReconnect: true, retryCount: 1 } as HostV2,
    ],
    catalog: null,
    activeSession: '',
    refreshAll: vi.fn().mockResolvedValue(undefined),
    goTo: vi.fn(),
    resolvedTheme: 'light',
    preferences: { theme: 'system', density: 'comfortable', sidebarCollapsed: false },
    update: vi.fn(),
    openShortcuts: vi.fn(),
    configs: [
      { name: 'etch-01.json' },
      { name: 'clean-02.json' },
    ],
    ...overrides,
  };
}

describe('buildCommandItems', () => {
  it('补出未启动设备命令且不重复已启动会话；状态提示用中文四态', () => {
    const deps0 = deps();
    const items = buildCommandItems(deps0);
    const unstarted = items.filter((item) => item.id === 'device:clean-02.json');
    expect(unstarted).toHaveLength(1);
    expect(unstarted[0].hint).toBe('未启动 · 设备');
    unstarted[0].run();
    expect(deps0.goTo).toHaveBeenCalledWith('device-open:clean-02.json');

    /* 已被会话占用的 etch-01.json 不再生成第二条同名命令 */
    expect(items.filter((item) => item.label === '打开设备 etch-01')).toHaveLength(0);
    const sessionCmd = items.find((item) => item.id === 'device:01JXYZABCDEFGHIJKLMNOPQR');
    expect(sessionCmd?.hint).toContain('未启动');

    const hostHints = items.filter((item) => item.group === '主机').map((item) => item.hint);
    expect(hostHints).toEqual(['连接失败 · 主机', '重连中 · 主机']);
  });
});
