// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import { flush } from '../../test/renderHook';
import { CycleRunCard } from './CyclePanel';
import type { BackendController } from '../../state/useBackend';
import type { Notifier } from '../../state/useToasts';
import type { CycleRuntimeView } from '../../api';

/**
 * 运行卡首帧（W16）：以前只靠 1.5 秒轮询，挂载后必定先显示一段"运行态读取中…"。
 * 这里钉死三件事：挂载立刻取一次、切设备重置 loaded、首轮失败上行内原因。
 */

const cycle = vi.fn();
const notifier = {
  success: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
} as unknown as Notifier;

function backend(): BackendController {
  return {
    sessions: [],
    client: { cycle },
    cycleStart: vi.fn(),
    cycleStop: vi.fn(),
  } as unknown as BackendController;
}

/** 一份"跑起来了"的快照：状态行会显示第几片。 */
const RUNNING: CycleRuntimeView = {
  state: 'RUNNING', startedAt: 1, waferIndex: 2, phaseMs: 300,
  totalWafers: 10, firedCount: 4, hasCycle: true,
};

afterEach(() => {
  cleanupComponents();
  cycle.mockReset();
});

describe('周期运行卡首帧', () => {
  it('挂载立刻取一次，不等第一个轮询节拍', async () => {
    cycle.mockResolvedValue(RUNNING);
    const view = renderComponent(
      <CycleRunCard backend={backend()} notifier={notifier} deviceId="D1" />,
    );

    /* 没有 advanceTimersByTime：如果还靠 setInterval，这里必然是 0 次 */
    expect(cycle).toHaveBeenCalledTimes(1);
    expect(cycle).toHaveBeenCalledWith('D1');
    expect(await view.findByText(/第 3 片/)).toBeTruthy();
    expect(view.container.textContent).not.toContain('运行态读取中');
    view.unmount();
  });

  it('切设备时 loaded 重置，新设备首帧未返回前显示读取中', async () => {
    cycle.mockResolvedValueOnce(RUNNING);
    let resolveNext: (view: CycleRuntimeView) => void = () => undefined;
    cycle.mockImplementationOnce(() => new Promise<CycleRuntimeView>((done) => { resolveNext = done; }));
    const view = renderComponent(
      <CycleRunCard backend={backend()} notifier={notifier} deviceId="D1" />,
    );
    await flush();
    expect(view.container.textContent).toContain('第 3 片');

    view.rerender(<CycleRunCard backend={backend()} notifier={notifier} deviceId="D2" />);
    expect(cycle).toHaveBeenCalledTimes(2);
    expect(view.container.textContent).toContain('运行态读取中');
    expect(view.container.textContent).not.toContain('第 3 片');

    await flush();
    resolveNext({ ...RUNNING, waferIndex: 7 });
    await flush();
    expect(view.container.textContent).toContain('第 8 片');
    view.unmount();
  });

  it('首轮失败显示稳定中文原因，不再误报"设备未启动"', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    cycle.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:8080'));
    const view = renderComponent(
      <CycleRunCard backend={backend()} notifier={notifier} deviceId="D1" />,
    );
    await flush();

    expect(view.container.textContent).toContain('周期运行态没读到');
    expect(view.container.textContent).toContain('每 1.5 秒会自动重试');
    expect(view.container.textContent).not.toContain('设备未启动');
    /* 原始异常只进控制台 */
    expect(error).toHaveBeenCalled();
    expect(view.container.textContent).not.toContain('ECONNREFUSED');
    error.mockRestore();
    view.unmount();
  });
});
