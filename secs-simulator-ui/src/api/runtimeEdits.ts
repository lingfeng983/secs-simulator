/**
 * v2 设备运行时编辑端点：目录（CEID / RPTID / SVID）增删改与 SVID 钉值。
 *
 * <p>这些改动只作用于当前运行（写 runtime.db 的覆盖层），不碰配置正文；
 * 重载或重启后按配置恢复。要长期保留请到配置区修改并保存。</p>
 */

import type {
  ApiClient,
  RuntimeCatalogKind,
  RuntimeCatalogPayload,
} from './types';
import { apiUrl, commandStatus, request } from './base';

/** 域模块只实现运行时编辑这一块：少写一个方法在编译期就报出来。 */
type RuntimeEditApi = Pick<
  ApiClient,
  | 'addCatalogEntry'
  | 'updateCatalogEntry'
  | 'removeCatalogEntry'
  | 'pinSvidValue'
  | 'unpinSvidValue'
>;

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

function catalogUrl(deviceId: string, kind: RuntimeCatalogKind, key?: number): string {
  const base = `/api/v2/devices/${encodeURIComponent(deviceId)}/runtime/catalog/${kind}`;
  return key === undefined ? base : `${base}/${key}`;
}

export const runtimeEditApi: RuntimeEditApi = {
  async addCatalogEntry(deviceId, kind, body) {
    return commandStatus(await request(apiUrl(catalogUrl(deviceId, kind)), {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    }));
  },

  async updateCatalogEntry(deviceId, kind, key, body) {
    return commandStatus(await request(apiUrl(catalogUrl(deviceId, kind, key)), {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    }));
  },

  async removeCatalogEntry(deviceId, kind, key) {
    return commandStatus(await request(apiUrl(catalogUrl(deviceId, kind, key)), {
      method: 'DELETE',
    }));
  },

  async pinSvidValue(deviceId, svid, value) {
    return commandStatus(await request(
      apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/runtime/svids/${svid}/pin`),
      { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ value }) },
    ));
  },

  async unpinSvidValue(deviceId, svid) {
    return commandStatus(await request(
      apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/runtime/svids/${svid}/pin`),
      { method: 'DELETE' },
    ));
  },
};
