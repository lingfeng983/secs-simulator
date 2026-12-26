import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OnboardingGuide } from './OnboardingGuide';
import type { DeviceRow } from './deviceOpsRows';

/**
 * 上手引导：三步的状态从清单里推出来，做到就自己退场。
 */
function row(overrides: Partial<DeviceRow>): DeviceRow {
  return {
    id: 'dev-a',
    state: 'CLOSED',
    device: 'DEV-A',
    config: 'dev-a.json',
    units: 1,
    lastError: '',
    counters: {},
    port: 5001,
    hostSim: false,
    msgsPerMin: 0,
    s6f11PerMin: 0,
    lastEventAt: 0,
    activeAlarms: 0,
    ...overrides,
  } as DeviceRow;
}

function render(rows: readonly DeviceRow[], goTo?: (id: string) => void): string {
  return renderToStaticMarkup(
    <OnboardingGuide
      rows={rows}
      busy={false}
      onCreateDemo={() => undefined}
      onStartDevice={() => undefined}
      goTo={goTo}
    />,
  );
}

describe('OnboardingGuide', () => {
  it('没有设备时只给「创建演示设备」这一个动作', () => {
    const html = render([]);

    expect(html).toContain('三步跑通一台设备');
    expect(html).toContain('创建演示设备');
    expect(html).not.toContain('去主机清单');
    expect(html).not.toContain('启动 DEV-A');
  });

  it('有设备但都没启动时给「启动」动作', () => {
    const html = render([row({})]);

    expect(html).not.toContain('>创建演示设备</button>');
    expect(html).toContain('启动 DEV-A');
  });

  it('设备已启动但主机没连上时只留第三步的入口', () => {
    const html = render([row({ id: 'dev-a', state: 'OPEN' })], vi.fn());

    expect(html).toContain('去主机清单');
    expect(html).not.toContain('启动 DEV-A');
  });

  it('三步都完成后自己退场', () => {
    const html = render([row({ id: 'dev-a', state: 'OPEN', controlState: 'ONLINE', hasPeer: true })]);

    expect(html).toBe('');
  });
});
