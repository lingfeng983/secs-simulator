/**
 * 远程更新检查端点：/api/v2/system/update。
 *
 * <p>后端代理访问 GitHub Releases（浏览器直连会撞 CORS 与匿名配额），
 * 前端只负责展示版本、更新说明与下载入口。</p>
 */

import type { ApiClient, UpdateStatus } from './types';
import { apiUrl, readJson, request } from './base';

/** 更新检查要等后端访问 GitHub（最长 10 秒），超时给足 15 秒。 */
const UPDATE_CHECK_TIMEOUT_MS = 15_000;

/** 域模块只实现更新检查这一块：少写一个方法在编译期就报出来。 */
type UpdateApi = Pick<ApiClient, 'checkUpdate'>;

export const updateApi: UpdateApi = {
  async checkUpdate(refresh = false): Promise<UpdateStatus> {
    const query = refresh ? '?refresh=1' : '';
    const body = await readJson<UpdateStatus>(await request(
      apiUrl(`/api/v2/system/update${query}`),
      {},
      UPDATE_CHECK_TIMEOUT_MS,
    ));
    return {
      ok: body.ok === true,
      source: body.source ?? '',
      repo: body.repo ?? '',
      currentVersion: body.currentVersion ?? '',
      latestVersion: body.latestVersion ?? '',
      updateAvailable: body.updateAvailable === true,
      releaseName: body.releaseName ?? '',
      releaseUrl: body.releaseUrl ?? '',
      publishedAt: body.publishedAt ?? '',
      notes: body.notes ?? '',
      assets: Array.isArray(body.assets) ? body.assets : [],
      checkedAt: typeof body.checkedAt === 'number' ? body.checkedAt : 0,
    };
  },
};
