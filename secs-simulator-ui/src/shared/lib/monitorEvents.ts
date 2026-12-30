/** 打开消息监控抽屉的全局事件名（任意页面/面板里的链接都能拉开抽屉）。 */
export const OPEN_MONITOR_EVENT = 'secs:open-monitor';

/** 请求外壳拉开「消息监控」抽屉。 */
export function openMonitorDrawer(): void {
  window.dispatchEvent(new Event(OPEN_MONITOR_EVENT));
}
