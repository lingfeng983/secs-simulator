/**
 * 区域分组端点：/api/v1/ui/regions。
 *
 * <p>分组是「界面怎么组织设备」，原先只存在浏览器 localStorage：换一台机器
 * 打开界面就全变成默认分组。现在由后端落 config.db，与设备配置同库备份。</p>
 */

import type { ApiClient, UiRegions } from './types';
import { apiUrl, readJson, request } from './base';

/** 域模块只实现区域分组这一块：少写一个方法在编译期就报出来。 */
type RegionsApi = Pick<ApiClient, 'regions' | 'saveRegions'>;

export const regionsApi: RegionsApi = {
  async regions(): Promise<UiRegions> {
    const body = await readJson<Partial<UiRegions>>(await request(apiUrl('/api/v1/ui/regions')));
    return {
      names: Array.isArray(body.names) ? body.names : [],
      devices: body.devices ?? {},
      hosts: body.hosts ?? {},
    };
  },

  async saveRegions(regions: UiRegions): Promise<void> {
    await readJson<{ ok?: boolean }>(await request(apiUrl('/api/v1/ui/regions'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(regions),
    }));
  },
};
