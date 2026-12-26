import { useEffect } from 'react';
import type { BackendController } from './useBackend';

/** 心跳间隔：后端 45 秒不续期就失效，15 秒一次能容忍两次丢包。 */
const HEARTBEAT_MS = 15_000;

/**
 * 配置页打开期间声明「我在编辑这台设备」，离开时撤销。
 *
 * <p>清单靠这条声明给设备打上「他人编辑中」的标记，两个人同时改同一台时
 * 提前看得见（ADR-0023）。它不是锁：声明失败只影响别人看不看得见你，
 * 不影响编辑与保存本身，所以这里静默处理所有失败。</p>
 *
 * @param backend    后端控制器
 * @param configName 正在编辑的配置文件名；空串表示没有可声明的对象
 */
export function useEditingClaim(backend: BackendController, configName: string): void {
  const client = backend.client;
  useEffect(() => {
    if (client === null || client === undefined || configName === '') {
      return;
    }
    let active = true;
    const claim = () => {
      if (!active) {
        return;
      }
      void client.claimEditing(configName).catch(() => {
        /* 声明失败只是别人看不到你在改，不影响编辑本身 */
      });
    };
    claim();
    const timer = window.setInterval(claim, HEARTBEAT_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
      void client.releaseEditing(configName).catch(() => {
        /* 撤销失败会随过期自动消失，不需要再补一次 */
      });
    };
  }, [client, configName]);
}
