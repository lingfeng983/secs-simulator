import {
  DEVICE_CONFIG_PAGES,
  DEVICE_CONFIG_PAGE_LABELS,
  DEVICE_RUNTIME_PAGES,
  DEVICE_RUNTIME_PAGE_LABELS,
  HOST_CONFIG_PAGES,
  HOST_CONFIG_PAGE_LABELS,
  HOST_RUNTIME_PAGES,
  HOST_RUNTIME_PAGE_LABELS,
  type DeviceConfigPage,
  type DevicePage,
  type DeviceRuntimePage,
  type DeviceZone,
  type HostConfigPage,
  type HostPage,
  type HostRuntimePage,
  type HostZone,
} from './router';

/* 路由解析已保证 page 属于对应 zone 的清单；这里用类型谓词收窄，
   替代原来的 `as never` 双重断言（评审 2026-11-24 P3-8）。 */
export function devicePageLabel(zone: DeviceZone, page: DevicePage): string {
  if (zone === 'config') {
    return DEVICE_CONFIG_PAGES.includes(page as DeviceConfigPage)
      ? DEVICE_CONFIG_PAGE_LABELS[page as DeviceConfigPage]
      : '';
  }
  return DEVICE_RUNTIME_PAGES.includes(page as DeviceRuntimePage)
    ? DEVICE_RUNTIME_PAGE_LABELS[page as DeviceRuntimePage]
    : '';
}

export function hostPageLabel(zone: HostZone, page: HostPage): string {
  if (zone === 'config') {
    return HOST_CONFIG_PAGES.includes(page as HostConfigPage)
      ? HOST_CONFIG_PAGE_LABELS[page as HostConfigPage]
      : '';
  }
  return HOST_RUNTIME_PAGES.includes(page as HostRuntimePage)
    ? HOST_RUNTIME_PAGE_LABELS[page as HostRuntimePage]
    : '';
}
