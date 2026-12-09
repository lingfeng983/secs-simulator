import { describe, expect, it } from 'vitest';
import { errorReason } from './errorReason';

/** 横幅只显示稳定中文原因，不把 fetch failed / ECONNREFUSED 之类原样摆给用户。 */

describe('错误的界面说法', () => {
  it('网络类异常统一说「连不上后端」', () => {
    expect(errorReason('TypeError: Failed to fetch', '读失败')).toBe('连不上后端');
    expect(errorReason('connect ECONNREFUSED 127.0.0.1:8080', '读失败')).toBe('连不上后端');
  });

  it('超时 / 权限 / 404 / 5xx 各自有稳定说法', () => {
    expect(errorReason('AbortError: timeout 8000ms', '读失败')).toBe('后端响应超时');
    expect(errorReason('HTTP 403 Forbidden', '读失败')).toBe('没有访问权限');
    expect(errorReason('HTTP 404 Not Found', '读失败')).toBe('后端没有这个接口或资源');
    expect(errorReason('HTTP 503', '读失败')).toBe('后端处理请求时出错');
  });

  it('判不出类型时用调用方给的下一步动作', () => {
    expect(errorReason('weird cause', '请检查配置目录权限')).toBe('请检查配置目录权限');
  });
});
