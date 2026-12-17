import { useEffect, useState } from 'react';
import { useVisibilityInterval } from '../../../state/useVisibilityInterval';
import { Panel } from '../../../shared/ui/Panel';
import { FieldLabel } from '../../../shared/ui/FieldLabel';
import type { CollectorState } from '../../../api';
import { parseIdList, useCollectPlans, useTracePlans } from '../../../state/hostPlans';
import type { PanelArgs } from './hostPanelShared';

/**
 * 概览：名称（热生效）+ 连接目标（保存后手动「使设置生效」）+ 采集方案概览。
 *
 * <p>2026-11-18 P3：名称与目标分开保存。名称不参与建链，改完立刻生效、不涨
 * 设置版本；只有目标（地址 / 端口 / Device ID）变了才需要重建链路，那时才挂
 * 「设置待生效」并把「使设置生效」交给操作员点——改个名字不该顺手断一次正在
 * 采样的连接。</p>
 */
export function HostOverviewPanel({ hostId, hosts, readOnly, client }: PanelArgs): JSX.Element {
  const host = hosts.find(hostId);
  const [name, setName] = useState('');
  const [host_, setHost_] = useState('');
  const [port, setPort] = useState('5000');
  const [deviceId, setDeviceId] = useState('0');
  const [protocol, setProtocol] = useState('hsms-ss');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadedFor, setLoadedFor] = useState('');
  const [tracePlans] = useTracePlans(hostId);
  const [collectPlans] = useCollectPlans(hostId);
  const [collector, setCollector] = useState<CollectorState | null>(null);

  useEffect(() => {
    if (host !== null && loadedFor !== host.id) {
      setLoadedFor(host.id);
      setName(host.name);
      setHost_(host.target.split(':')[0] ?? '');
      setPort(String(host.port));
      setDeviceId(String(host.deviceId));
      setProtocol(host.protocol === 'secs1-tcp' ? 'secs1-tcp' : 'hsms-ss');
    }
  }, [host, loadedFor]);

  /* 采集概览：S1F3 采集器的运行状态是活数据，2 秒刷一次（N6：后台标签页跳过）。 */
  useEffect(() => {
    if (client === null) {
      return;
    }
    let cancelled = false;
    void client.hostInstanceCollector(hostId)
      .then((body) => { if (!cancelled) { setCollector(body); } })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [client, hostId]);
  useVisibilityInterval(() => {
    if (client === null) {
      return;
    }
    void client.hostInstanceCollector(hostId).then(setCollector).catch(() => undefined);
  }, 2_000);

  if (host === null) {
    return <p className="hint">主机不存在。</p>;
  }
  /* 一台主机可以同时挂多份采集器：概览只给份数与合计，明细在「数据采集」页 */
  const collectorPlans = collector?.collectors ?? [];
  const runningPlans = collectorPlans.filter((item) => item.running === true);
  const totalSamples = runningPlans.reduce((sum, item) => sum + (item.samples ?? 0), 0);
  const totalErrors = runningPlans.reduce((sum, item) => sum + (item.decodeErrors ?? 0), 0);
  const totalSvids = collectorPlans.reduce((sum, item) => sum + (item.svids?.length ?? 0), 0);

  /* 目标地址在 host.target 里是 "host:port"，地址部分单独比 */
  const currentHost = host.target.split(':')[0] ?? '';
  const currentProtocol = host.protocol === 'secs1-tcp' ? 'secs1-tcp' : 'hsms-ss';
  const nameDirty = name.trim() !== host.name && name.trim() !== '';
  const targetDirty = host_ !== currentHost
    || Number(port) !== host.port
    || (Number(deviceId) || 0) !== host.deviceId
    || protocol !== currentProtocol;
  /* 设置版本没追平 = 有目标改动还没生效 */
  const pendingApply = host.settingRevision > host.appliedRevision;

  /**
   * 一次保存名称 + 目标：后端按实际改动返回 changed / needsReconnect，
   * 页面据此提示「立即生效」还是「待使设置生效」，不再拆成两个保存按钮。
   */
  const save = () => {
    setBusy(true);
    setError('');
    setNotice('');
    hosts.saveSettings(hostId, {
      name: name.trim() === '' ? host.name : name.trim(),
      host: host_.trim(),
      port: Number(port),
      deviceId: Number(deviceId) || 0,
      protocol,
    })
      .then((result) => {
        if (result.changed.length === 0) {
          setNotice('没有需要保存的改动');
        } else if (result.changed.includes('target')) {
          setNotice(result.needsReconnect
            ? '已保存；点「使设置生效」按新目标重建链路'
            : '已保存；新目标下次连接时生效');
        } else {
          setNotice('名称已保存（立即生效，连接未中断）');
        }
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  const dirty = nameDirty || targetDirty;

  const applySettings = () => {
    setBusy(true);
    setError('');
    setNotice('');
    hosts.apply(hostId)
      .then(() => setNotice('设置已生效（链路已按新目标重建）'))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className="panel-stack">
      {/* 摘要卡前置：先一眼看到配置与运行状态，再往下改设置 */}
      <Panel id="panel-host-overview-collect" title="采集概览" headless>
        <div className="overview-grid">
          <div className="overview-card">
            <h3>Trace 采集方案（S2F23 → S6F1）</h3>
            <span className="overview-value">{tracePlans.length}</span>
            <span className="hint-inline"> 份</span>
            {tracePlans.length === 0 ? (
              <p className="hint">还没有保存方案；到「配置区 · Trace 设置」保存后可一键调用。</p>
            ) : (
              <ul>
                {tracePlans.slice(0, 6).map((plan) => (
                  <li key={plan.id}>{plan.name} · TRID {plan.trid} · {parseIdList(plan.svids).length} 个变量</li>
                ))}
                {tracePlans.length > 6 && <li>…另有 {tracePlans.length - 6} 份</li>}
              </ul>
            )}
          </div>
          <div className="overview-card">
            <h3>S1F3 采集方案</h3>
            <span className="overview-value">{collectPlans.length}</span>
            <span className="hint-inline"> 份</span>
            {collectPlans.length === 0 ? (
              <p className="hint">还没有保存方案；到「配置区 · 采集设置」保存后可一键下发。</p>
            ) : (
              <ul>
                {collectPlans.slice(0, 6).map((plan) => (
                  <li key={plan.id}>{plan.name} · CEID {plan.startCeid}/{plan.stopCeid} · {parseIdList(plan.svids).length} 个变量</li>
                ))}
                {collectPlans.length > 6 && <li>…另有 {collectPlans.length - 6} 份</li>}
              </ul>
            )}
          </div>
          <div className="overview-card">
            <h3>S1F3 采集器当前状态</h3>
            <span className={`overview-value${runningPlans.length > 0 ? ' tone-ok' : ''}`}>
              {runningPlans.length > 0
                ? `采集中 ${runningPlans.length} 份`
                : collectorPlans.length > 0 ? '已配置 · 待启动' : '未配置'}
            </span>
            <ul>
              <li>采集计划：{collectorPlans.length} 份{runningPlans.length > 0 ? `（在采 ${runningPlans.length} 份）` : ''}</li>
              <li>样本点：{totalSamples} · 解码错误：{totalErrors}</li>
              <li>采集变量：{totalSvids} 个</li>
            </ul>
          </div>
        </div>
      </Panel>

      <Panel id="panel-host-overview" title="主机概览" headless>
        {error !== '' && <p className="inline-note danger">{error}</p>}
        {notice !== '' && <p className="inline-note">{notice}</p>}

        {pendingApply && (
          <div className="pending-banner settings">
            <span className="pending-tag">待生效</span>
            <span>
              设置 v{host.settingRevision} 已保存，当前生效的是 v{host.appliedRevision}。
              {host.open
                ? '点「使设置生效」按新目标重建链路。'
                : '主机未连接：下次连接会直接用新目标。'}
            </span>
            {!readOnly && (
              <button
                type="button"
                className="primary"
                disabled={busy || !host.open}
                title={host.open ? '断开并按新目标重连（Trace/采集会中断，计数保留）' : '主机未连接，无需重建'}
                onClick={applySettings}
              >
                使设置生效
              </button>
            )}
          </div>
        )}

        {/* 一行一个配置项、标题列对齐（.modal-field 栅格）；说明收进标题悬浮气泡，
            表单不再被"名称整行 + 三行宽窄不一"撑得参差不齐 */}
        <div className="cfg-section modal-form">
          <label className="field modal-field">
            <FieldLabel text="名称" help="主机的显示名，不参与建链：保存后立即生效，不会中断连接。" />
            <input value={name} disabled={readOnly} aria-label="主机名称"
              onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="field modal-field">
            <FieldLabel text="协议" help="与设备通信的协议：HSMS-SS（SEMI E37.1，默认）或 SECS-I over TCP（SEMI E4）；须与设备侧一致，改动保存后要点「使设置生效」重建链路。" />
            <select value={protocol} disabled={readOnly} aria-label="协议"
              onChange={(event) => setProtocol(event.target.value)}>
              <option value="hsms-ss">HSMS-SS（SEMI E37.1）</option>
              <option value="secs1-tcp">SECS-I over TCP（SEMI E4）</option>
            </select>
          </label>
          <label className="field modal-field">
            <FieldLabel text="目标地址" help="设备的 IP / 主机名；改动保存后要点「使设置生效」重建链路（正在跑的 Trace / 采集会中断）。" />
            <input value={host_} disabled={readOnly} aria-label="目标地址"
              onChange={(event) => setHost_(event.target.value)} />
          </label>
          <label className="field modal-field">
            <FieldLabel text="端口" help="设备监听端口（1-65535，HSMS / SECS-I 都走这个 TCP 端口）；改动保存后要点「使设置生效」重建链路。" />
            <input type="number" min={1} max={65535} value={port} disabled={readOnly} aria-label="端口"
              onChange={(event) => setPort(event.target.value)} />
          </label>
          <label className="field modal-field">
            <FieldLabel text="Device ID" help="会话级 Device ID（HSMS / SECS-I 通用），须与设备侧一致；改动保存后要点「使设置生效」重建链路。" />
            <input type="number" min={0} value={deviceId} disabled={readOnly} aria-label="Device ID"
              onChange={(event) => setDeviceId(event.target.value)} />
          </label>

          {!readOnly && (
            <div className="editor-foot">
              <span className="hint">
                当前设置 v{host.settingRevision} · {host.open ? `生效 v${host.appliedRevision}` : '离线'}
                {host.autoReconnect ? ' · 自动重连开' : ''}
              </span>
              <button
                type="button"
                className="primary"
                disabled={busy || !dirty || host_.trim() === '' || !(Number(port) >= 1 && Number(port) <= 65535)}
                onClick={save}
              >
                保存
              </button>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
