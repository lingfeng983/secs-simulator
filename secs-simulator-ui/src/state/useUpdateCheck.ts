import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApiClient, UpdateStatus } from '../api';

/** 远程更新检查的界面状态。 */
export interface UpdateCheckState {
  /** 最近一次成功的检查结果；还没查到过时为 null。 */
  status: UpdateStatus | null;
  /** 是否有一次检查正在进行。 */
  checking: boolean;
  /** 最近一次检查失败的原因；成功时为空串。 */
  error: string;
  /** 跳过服务端缓存强制重新检查。 */
  refresh: () => Promise<void>;
}

/**
 * 启动后自动检查一次 GitHub 最新版本，并在需要时强制刷新。
 *
 * <p>自动检查只在后端可用（health 已拿到）后跑一次：后端不可达时请求只会多一条
 * 网络错误，弹窗里也会出现一条与更新无关的失败。失败原因不主动弹提示，
 * 用户点开更新弹窗或手动刷新时再看得到。</p>
 */
export function useUpdateCheck(client: ApiClient | null, enabled: boolean): UpdateCheckState {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const autoChecked = useRef(false);

  const run = useCallback(async (refresh: boolean) => {
    if (client === null) {
      return;
    }
    setChecking(true);
    try {
      const next = await client.checkUpdate(refresh);
      setStatus(next);
      setError('');
    } catch (failure) {
      setError((failure as Error)?.message ?? '检查更新失败');
    } finally {
      setChecking(false);
    }
  }, [client]);

  useEffect(() => {
    if (!enabled || autoChecked.current || client === null) {
      return;
    }
    autoChecked.current = true;
    void run(false);
  }, [client, enabled, run]);

  const refresh = useCallback(async () => {
    await run(true);
  }, [run]);

  return useMemo(() => ({ status, checking, error, refresh }), [status, checking, error, refresh]);
}
