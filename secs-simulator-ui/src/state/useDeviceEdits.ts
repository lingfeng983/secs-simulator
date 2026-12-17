import { useCallback, useMemo, useRef } from 'react';
import type { ApiClient, PreviewData } from '../api';
import { previewWindow } from '../shared/lib/previewWindow';
import type { Notifier } from './useToasts';

/**
 * 运行时只读预览：只回放某一条编排计划。
 *
 * <p>定义类编辑（计划 / 报告 / 事件 / 状态变量的增删改）已上收配置区，
 * 直接写配置草稿；运行区不再提供运行时目录编辑，因此原 runEdit 链
 * （add/update/delete × plans/ceids/reports/svids、钉值）整体移除。</p>
 */
export interface DeviceEditDeps {
  client: ApiClient | null;
  notifier: Notifier;
}

export function useDeviceEdits({ client, notifier }: DeviceEditDeps) {
  const notifierRef = useRef(notifier);
  notifierRef.current = notifier;

  /**
   * 取某会话自己的时钟读数（毫秒，从会话打开起算）。
   *
   * <p>运行态预览的时间轴是<b>会话时钟</b>（引擎时钟在会话打开时建零点），
   * 不是进程 uptime（{@code /health} 那个从服务启动算起）。两者在服务起来
   * 几分钟后才开的会话上差出好几分钟，拿进程 uptime 当右端点会把窗口整个
   * 挪到会话"未来"，片内事件与计划触发标记一个都落不进来。</p>
   */
  const sessionUptime = useCallback(async (sessionId: string): Promise<number | undefined> => {
    if (client === null) {
      return undefined;
    }
    const rows = await client.overview();
    return rows.find((item) => item.id === sessionId)?.uptimeMs;
  }, [client]);

  /** 只回放某一条编排计划，用于「这个事件及其参数的周期预览」。 */
  const previewPlan = useCallback(
    async (sessionId: string, planId: string, windowMs: number): Promise<PreviewData | null> => {
      if (client === null || planId === '') {
        return null;
      }
      try {
        const { from, to } = previewWindow(await sessionUptime(sessionId), windowMs);
        return await client.preview(sessionId, from, to, 120, undefined, true, planId);
      } catch (error) {
        notifierRef.current.error('事件预览失败', (error as Error).message);
        return null;
      }
    },
    [client, sessionUptime],
  );

  /**
   * 整台设备的运行态预览：曲线 + 全部事件标记（含工艺周期的片内事件）。
   *
   * <p>与上面只回放一条计划的区别：不带 plan 过滤，片内事件也在里面
   * （planId 标记为 'cycle'），调用方按自己的口径再过滤一次。</p>
   */
  const previewSession = useCallback(
    async (sessionId: string, windowMs: number): Promise<PreviewData | null> => {
      if (client === null || sessionId === '') {
        return null;
      }
      try {
        const { from, to } = previewWindow(await sessionUptime(sessionId), windowMs);
        return await client.preview(sessionId, from, to, 120, undefined, true);
      } catch (error) {
        notifierRef.current.error('预览失败', (error as Error).message);
        return null;
      }
    },
    [client, sessionUptime],
  );

  return useMemo(
    () => ({
      previewPlan,
      previewSession,
    }),
    [previewPlan, previewSession],
  );
}
