import { useCallback, useEffect, useState } from 'react';
import type { DeviceLinkState } from '../../api';
import type { BackendController } from '../../state/useBackend';
import { diagnose, type DiagnosisStep } from '../../shared/lib/connectionDiagnosis';
import { Modal } from '../../shared/ui/Modal';
import type { DeviceRow } from './deviceOpsRows';

/**
 * 连接诊断：主机连不上时，一屏说清卡在哪一步、下一步做什么。
 *
 * <p>清单里的徽标只有「启动 / 离线 / 在线」四档，用户得自己猜是设备没启动、
 * 端口被占用、主机填错了端口，还是设备没上线。这里把链路建立的顺序拆成四步，
 * 每步给状态与下一步，能直接点的动作就放在那一步旁边。</p>
 */

const STATUS_LABEL: Record<DiagnosisStep['status'], string> = {
  ok: '已通过',
  fail: '卡在这里',
  wait: '还轮不到',
};

const STATUS_TONE: Record<DiagnosisStep['status'], string> = {
  ok: 'ok',
  fail: 'danger',
  wait: 'muted',
};

const ACTION_LABEL: Record<DiagnosisStep['action'], string> = {
  '': '',
  start: '启动',
  relisten: '重新监听',
  hosts: '去主机清单',
  online: '上线',
};

export interface ConnectionDiagnosisModalProps {
  open: boolean;
  /** 诊断对象；关掉弹框前保持不变。 */
  row: DeviceRow | null;
  backend: BackendController;
  onClose: () => void;
  /** 跳转（去主机清单）。 */
  goTo?: (id: string) => void;
}

/** 从配置原文里读设备编号；读不出来返回 0（诊断里就不提这一项）。 */
function readDeviceId(text: string): number {
  if (text === '') {
    return 0;
  }
  try {
    const session = (JSON.parse(text) as { session?: { deviceId?: unknown } }).session;
    const value = session?.deviceId;
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  } catch {
    /* 配置读不懂就不显示设备编号：其余几步照样有用 */
    return 0;
  }
}

export function ConnectionDiagnosisModal({
  open,
  row,
  backend,
  onClose,
  goTo,
}: ConnectionDiagnosisModalProps): JSX.Element | null {
  const [link, setLink] = useState<DeviceLinkState | null>(null);
  const [deviceId, setDeviceId] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (row === null) {
      return;
    }
    setLoading(true);
    setError('');
    try {
      const target = row.configOnly ?? row.id;
      const hasConfig = row.config !== undefined && row.config !== '';
      const [linkState, snapshot] = await Promise.all([
        backend.client === null ? Promise.resolve(null) : backend.client.deviceLink(target),
        hasConfig ? backend.readConfig(row.config ?? '') : Promise.resolve(null),
      ]);
      setLink(linkState);
      setDeviceId(readDeviceId(snapshot?.text ?? ''));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, [row, backend]);

  useEffect(() => {
    if (open) {
      void refresh();
      return;
    }
    setLink(null);
    setDeviceId(0);
    setError('');
  }, [open, refresh]);

  if (!open || row === null) {
    return null;
  }

  const steps = diagnose({
    hasSession: row.configOnly === undefined,
    state: row.configOnly === undefined ? row.state : '',
    phase: link?.phase ?? '',
    controlState: link?.controlState ?? row.controlState ?? '',
    hasPeer: row.hasPeer === true || link?.phase === 'CONNECTED',
    lastError: link !== null && link.lastError !== '' ? link.lastError : (row.lastError ?? ''),
    port: row.port,
    deviceId,
  });

  const runAction = async (action: DiagnosisStep['action']) => {
    if (action === '' || action === 'hosts') {
      if (action === 'hosts') {
        onClose();
        goTo?.('hosts');
      }
      return;
    }
    setBusy(true);
    try {
      if (action === 'start') {
        if (row.configOnly !== undefined) {
          await backend.createSession(row.configOnly);
        } else {
          await backend.connectSession(row.id);
        }
      } else if (action === 'relisten') {
        await backend.connectSession(row.id);
      } else {
        await backend.setDeviceOnline(row.id, true);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`连接诊断：${row.device}`}
      hint="按链路建立的顺序逐项检查：设备启动 → 端口监听 → 主机连接 → 设备上线"
      onClose={onClose}
      width="640px"
      footer={(
        <>
          <button type="button" onClick={() => void refresh()} disabled={loading || busy}>刷新</button>
          <button type="button" className="primary" onClick={onClose}>关闭</button>
        </>
      )}
    >
      {error !== '' && <p className="inline-note">{error}</p>}
      <ol className="diagnosis-steps">
        {steps.map((step) => (
          <li key={step.key} className={`diagnosis-step ${step.status}`}>
            <div className="diagnosis-head">
              <span className="diagnosis-title">{step.title}</span>
              <span className={`badge tone-${STATUS_TONE[step.status]}`}>{STATUS_LABEL[step.status]}</span>
            </div>
            <p className="diagnosis-detail">{step.detail}</p>
            {step.next !== '' && <p className="diagnosis-next">下一步：{step.next}</p>}
            {step.action !== '' && (
              <button
                type="button"
                className={step.status === 'fail' ? 'primary' : undefined}
                disabled={busy || loading}
                onClick={() => void runAction(step.action)}
              >
                {ACTION_LABEL[step.action]}
              </button>
            )}
          </li>
        ))}
      </ol>
    </Modal>
  );
}
