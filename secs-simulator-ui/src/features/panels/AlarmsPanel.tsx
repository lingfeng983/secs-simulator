import { useEffect, useMemo, useRef, useState } from 'react';
import { Panel } from '../../shared/ui/Panel';
import { ConfirmModal } from '../../shared/ui/ConfirmModal';
import { ApiError } from '../../api/base';
import type { ActiveAlarm } from '../../api';
import type { PanelBaseProps } from './types';
import { mergeActiveAlarms } from './alarmRows';
import { openMonitorDrawer } from '../../shared/lib/monitorEvents';

/** 报警文本会进 SECS-II 的 A 类型，只接受 US-ASCII。 */
function hasNonAscii(text: string): boolean {
  return /[^\x00-\x7F]/.test(text);
}

/**
 * 报警面板：当前活动报警 + 编辑报警并发送 / 压测。
 *
 * <p>活动报警清单以服务端为准（{@code GET /api/v2/devices/{id}/runtime/alarms}）：
 * 进面板或切设备时拉一次快照，之后用本会话的 S5F1 通知做增量——置位加一行、
 * 清除删一行。刷新页面不会丢状态，也不存在"计数比明细多"这种事。
 * 历史报文去右侧消息监控看 S5F1/S5F2 更直接。</p>
 */
export function AlarmsPanel({ backend, notifier, liveEvents }: PanelBaseProps): JSX.Element {
  const [alid, setAlid] = useState(1001);
  const [alarmText, setAlarmText] = useState('TEMP HIGH');
  const [alarmCategory, setAlarmCategory] = useState(1);
  /* 报警风暴 */
  const [stormCount, setStormCount] = useState('100');
  const [stormInterval, setStormInterval] = useState('0');
  const [stormRunning, setStormRunning] = useState(false);
  /* 风暴跑到第几条了：跑期间界面只显示"风暴中…"，用户看不出它是在跑还是卡住。 */
  const [stormProgress, setStormProgress] = useState<{ count: number; sent: number; failed: number } | null>(null);
  /* 次数超过 100 时先确认：风暴是往主机灌几千条 S5F1，误点一次代价不小。 */
  const [stormConfirm, setStormConfirm] = useState(false);
  /* 卸载时中止风暴轮询，避免组件卸载后继续打后端、弹提示。
     本面板只有"报警风暴"一个操作，所以一份 controller 就够：
     发送面板那两轮压测才需要各持一份（起一个会把另一个静默掐掉）。 */
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const { activeSession, client } = backend;
  const disabled = activeSession === '';

  /* 后端快照：进面板/切设备拉一次。undefined = 还没回来（不是"没有报警"）。 */
  const [snapshot, setSnapshot] = useState<ActiveAlarm[] | undefined>(undefined);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    setSnapshot(undefined);
    setLoadError('');
    if (client === null || activeSession === '') {
      return;
    }
    let cancelled = false;
    client
      .activeAlarms(activeSession)
      .then((list) => {
        if (!cancelled) {
          setSnapshot(list);
          setLoadError('');
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError((error as Error)?.message ?? '拉取失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, activeSession]);

  const alarmRows = useMemo(
    () => mergeActiveAlarms(snapshot, liveEvents, activeSession),
    [snapshot, liveEvents, activeSession],
  );
  /** 快照还没回来（不是"没有报警"）。没有会话/没有后端时不算加载中。 */
  const loading = client !== null && activeSession !== '' && snapshot === undefined && loadError === '';

  /** 对编辑好的报警信息做服务端压测:交替置位/清除。 */
  const runStorm = async () => {
    const count = Number.parseInt(stormCount, 10);
    if (!Number.isFinite(count) || count < 1 || count > 5000) {
      notifier.error('次数要在 1..5000 之间');
      return;
    }
    setStormRunning(true);
    setStormProgress({ count, sent: 0, failed: 0 });
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const stats = await backend.burst(activeSession, {
        kind: 'alarm',
        alid,
        text: alarmText,
        category: alarmCategory,
        count,
        intervalMs: Number.parseInt(stormInterval, 10) || 0,
      }, controller.signal, (progress) => setStormProgress(progress));
      notifier.info(`报警风暴完成：成功 ${stats.sent} / 失败 ${stats.failed}${(stats.skipped ?? 0) > 0 ? ` / 跳过 ${stats.skipped}` : ''}`);
    } catch (error) {
      /* 409 = 后端互斥保护：同一设备已有一轮压测/风暴在跑，不是失败。
         译成可操作的提示，而不是抛 "409 Conflict" 这种资源加载错误。 */
      if ((error as Error).name === 'AbortError') {
        /* 用户点了「停止查看」：只停前端轮询，服务端这一轮仍会跑完。
           说清楚这一点，别让用户以为风暴真的停了。 */
        notifier.info('已停止查看这一轮风暴', '服务端仍在把这一轮发完；主机侧可能还会收到剩余的报警。');
      } else if (error instanceof ApiError && error.status === 409) {
        notifier.info('已有压测正在进行', '请等当前这一轮结束后再点「报警风暴」');
      } else {
        notifier.error(`报警风暴失败：${(error as Error).message}`);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setStormRunning(false);
      setStormProgress(null);
    }
  };

  /** 次数超 100 先确认；1..100 直接跑。 */
  const requestStorm = () => {
    const count = Number.parseInt(stormCount, 10);
    if (Number.isFinite(count) && count > 100) {
      setStormConfirm(true);
      return;
    }
    void runStorm();
  };

  /** 置位/清除同一入口：文本先过 ASCII 校验，避免服务端才报错。 */
  const sendAlarm = (active: boolean) => {
    if (hasNonAscii(alarmText)) {
      notifier.error('报警文本只能包含 US-ASCII 字符', 'SECS-II 的 A 类型不接受中文等非 ASCII 字符');
      return;
    }
    void backend.setAlarm(activeSession, alid, active, alarmText, alarmCategory);
  };

  return (
    <div className="panel-stack">
      <Panel id="panel-active-alarms" title="当前活动报警" headless>
        {loadError !== '' && (
          <p className="hint">活动报警拉取失败：{loadError}。收到的置位/清除通知仍会即时反映在下面。</p>
        )}
        {alarmRows.length === 0 ? (
          loading ? (
            <p className="hint">正在读取活动报警…</p>
          ) : (
            <p className="hint">
              当前活动报警 0 条：置位报警后会出现在这里；历史 S5F1/S5F2 报文可
              <button type="button" className="link" onClick={openMonitorDrawer}>打开消息监控</button>
              查看。
            </p>
          )
        ) : (
          <p className="hint">
            当前活动报警 <b>{alarmRows.length}</b> 条。
          </p>
        )}
        {alarmRows.length > 0 && (
          <table className="effects-table">
            <thead>
              <tr><th>ALID</th><th>状态</th><th>类别</th><th>文本</th><th>时间</th></tr>
            </thead>
            <tbody>
              {alarmRows.map((row) => (
                <tr key={row.alid}>
                  <td className="mono">{row.alid}</td>
                  <td>
                    <span className="badge tone-danger">活动</span>
                  </td>
                  <td>{row.category === 0 ? '—' : row.category}</td>
                  <td className="mono">{row.text || '—'}</td>
                  <td className="mono">{new Date(row.at).toLocaleTimeString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel
        id="panel-alarms"
        title="报警"
        headless
        actionsAt="top"
        status={<span className="hint-inline">报警参数（用于置位 / 清除，也是风暴的报文模板）</span>}
        actions={
          <>
            <button
              type="button"
              onClick={() => sendAlarm(false)}
              disabled={disabled}
              title="清除报警（S5F1，带 W 位）"
            >
              清除报警
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => sendAlarm(true)}
              disabled={disabled}
              title="置位报警（S5F1，带 W 位）"
            >
              置位报警
            </button>
          </>
        }
      >
        {/* 禁用原因写在表单上方：按钮全灰时用户最想知道的是"怎么才能点"，
            悬停 title 要逐个按钮去碰才看得到。 */}
        {disabled && (
          <p className="hint" role="status">
            还没有选中已启动的设备：到设备清单点「启动」后，这里才能置位/清除报警、跑报警风暴。
          </p>
        )}
        <div className="preview-controls">
          <label className="field">
            ALID
            <input
              type="number"
              min={1}
              value={alid}
              onChange={(event) => setAlid(Number(event.target.value) || 1)}
              disabled={disabled}
            />
          </label>
          <label className="field">
            类别
            <input
              type="number"
              min={1}
              max={7}
              value={alarmCategory}
              onChange={(event) => setAlarmCategory(Math.min(7, Math.max(1, Number(event.target.value) || 1)))}
              disabled={disabled}
              title="E30：类别 1..7（0 无定义）"
            />
          </label>
          <label className="field field-wide">
            报警文本
            <input
              value={alarmText}
              maxLength={120}
              onChange={(event) => setAlarmText(event.target.value)}
              disabled={disabled}
              title="置位/清除在面板右上角：会向主机发送 S5F1（带 W 位，等待 S5F2）。SECS-II 的 A 类型只接受 US-ASCII 字符。"
            />
          </label>
        </div>

        <div className="alarm-storm-group">
          <h3 className="sub-title">报警风暴（压测）</h3>
          <p className="hint">按上面这组 ALID / 类别 / 报警文本参数，在服务端交替置位与清除，压测主机接收能力。</p>
        <div className="toolbar">
          <label className="field">
            风暴次数
            <input value={stormCount} onChange={(event) => setStormCount(event.target.value)} inputMode="numeric" />
          </label>
          <label className="field">
            间隔 ms
            <input value={stormInterval} onChange={(event) => setStormInterval(event.target.value)} inputMode="numeric" title="0 = 全速" />
          </label>
          <button
            type="button"
            className="primary"
            disabled={disabled || stormRunning}
            onClick={requestStorm}
            title="在服务端对上面编辑好的报警交替置位/清除，观察主机侧压力"
          >
            报警风暴
          </button>
          {stormRunning && (
            <>
              <span className="hint-inline" role="status">
                已发 {stormProgress?.sent ?? 0} / {stormProgress?.count ?? (Number.parseInt(stormCount, 10) || 0)}
                {(stormProgress?.failed ?? 0) > 0 ? ` · 失败 ${stormProgress?.failed}` : ''}
              </span>
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                title="停止在本页查看这一轮风暴的进度；服务端会把这一轮发完，主机侧仍会收到剩余报警"
              >
                停止查看
              </button>
            </>
          )}
        </div>
        </div>
        </Panel>

      <ConfirmModal
        open={stormConfirm}
        title="要发这么多报警吗？"
        message={`这一轮会向主机发送 ${Number.parseInt(stormCount, 10) || 0} 条 S5F1（交替置位/清除 ALID ${alid}）。主机侧要能承受这个量，误点的话只有等它跑完。`}
        confirmLabel="开始风暴"
        danger
        onConfirm={() => void runStorm()}
        onClose={() => setStormConfirm(false)}
      />
    </div>
  );
}
