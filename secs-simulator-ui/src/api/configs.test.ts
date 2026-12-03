// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configApi } from './configs';

/**
 * 配置域端点的两个要害：
 *
 * <ul>
 *   <li><b>批量新建的原因不能丢</b>：后端明确回了"前缀不能带斜杠"，
 *       前端把它丢掉的话，界面只剩一句"一台都没建"，用户无从下手。</li>
 *   <li><b>失败形状要统一</b>：调用方都按 {@code ApiError} 取 status/code，
 *       抛裸 Error 会把状态码弄丢。</li>
 * </ul>
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('configApi.createDevicesBatch', () => {
  it('把后端给的原因清单带回来', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({
        created: [],
        failed: [],
        conflicts: [],
        problems: ['批次前缀不能带斜杠'],
      }),
      { status: 422 },
    )));

    const result = await configApi.createDevicesBatch({
      template: 'etch',
      prefix: 'dev/',
      start: 1,
      count: 2,
      portBase: 5100,
      bindHost: '0.0.0.0',
      passive: true,
      startNow: false,
    });

    expect(result.problems).toEqual(['批次前缀不能带斜杠']);
  });

  it('后端没给 problems 时给空数组（调用方不用判 undefined）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ created: [{ name: 'dev-1' }], failed: [], conflicts: [] }),
      { status: 200 },
    )));

    const result = await configApi.createDevicesBatch({
      template: 'etch',
      prefix: 'dev-',
      start: 1,
      count: 1,
      portBase: 5100,
      bindHost: '0.0.0.0',
      passive: true,
      startNow: false,
    });

    expect(result.problems).toEqual([]);
    expect(result.created).toHaveLength(1);
  });

  it('整批重名（409）也当结果返回：冲突的名字要带回来', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({
        created: [],
        failed: [],
        conflicts: ['dev-1'],
        problems: ['设备名 dev-1 已存在'],
      }),
      { status: 409 },
    )));

    const result = await configApi.createDevicesBatch({
      template: 'etch',
      prefix: 'dev-',
      start: 1,
      count: 1,
      portBase: 5100,
      bindHost: '0.0.0.0',
      passive: true,
      startNow: false,
    });

    expect(result.conflicts).toEqual(['dev-1']);
    expect(result.problems).toEqual(['设备名 dev-1 已存在']);
  });
});

describe('configApi 的失败形状', () => {
  it('返回的不是批量结果时抛 ApiError（带状态码）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: 'bad-body' }),
      { status: 400 },
    )));

    await expect(configApi.createDevicesBatch({
      template: 'etch',
      prefix: 'dev-',
      start: 1,
      count: 1,
      portBase: 5100,
      bindHost: '0.0.0.0',
      passive: true,
      startNow: false,
    })).rejects.toMatchObject({ name: 'ApiError', status: 400 });
  });
});
