/**
 * 远程更新端点：/api/v2/system/update 与 /api/v2/system/update/download。
 *
 * <p>后端代理访问 GitHub Releases（浏览器直连会撞 CORS 与匿名配额），
 * 前端只负责展示版本、更新说明、版本差异摘要与下载入口。下载也走后端：
 * 桌面壳里的 webview 没有可靠的下载能力，而且安装包要落到后端工作目录，
 * 桌面壳才能按规则校验并启动它（ADR-0024）。</p>
 */

import type { ApiClient, UpdateChange, UpdateDownloadResult, UpdateStatus } from './types';
import { ApiError, apiUrl, readJson, request } from './base';

/** 更新检查要等后端访问 GitHub（最长 10 秒），超时给足 15 秒。 */
const UPDATE_CHECK_TIMEOUT_MS = 15_000;

/** 下载安装包要等后端从 GitHub 拉几十上百兆：超时给 10 分钟，与后端一致。 */
const UPDATE_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/** 域模块只实现更新这一块：少写一个方法在编译期就报出来。 */
type UpdateApi = Pick<ApiClient, 'checkUpdate' | 'downloadUpdateAsset'>;

/** 把后端给的差异摘要规整成数组：老后端没有这个字段时回空。 */
function readChanges(value: unknown): UpdateChange[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => {
    const change = (item ?? {}) as Partial<UpdateChange>;
    return {
      version: change.version ?? '',
      name: change.name ?? '',
      publishedAt: change.publishedAt ?? '',
      notes: change.notes ?? '',
    };
  });
}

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
      changes: readChanges((body as { changes?: unknown }).changes),
      checkedAt: typeof body.checkedAt === 'number' ? body.checkedAt : 0,
    };
  },
  async downloadUpdateAsset(asset: string): Promise<UpdateDownloadResult> {
    const response = await request(
      apiUrl('/api/v2/system/update/download'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ asset }),
      },
      UPDATE_DOWNLOAD_TIMEOUT_MS,
    );
    if (!response.ok) {
      /* 后端把原因写在 message 里（大小与发布页不一致、不是这次发布的产物……）：
         原样带给用户，别让「HTTP 502」把人挡在门外。 */
      const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
      throw new ApiError(
        response.status,
        body.error ?? 'update-download-failed',
        body.message ?? `下载失败（HTTP ${response.status}）`,
      );
    }
    const body = await readJson<UpdateDownloadResult>(response);
    return {
      name: body.name ?? asset,
      path: body.path ?? '',
      size: typeof body.size === 'number' ? body.size : 0,
      sha256: body.sha256 ?? '',
    };
  },
};
