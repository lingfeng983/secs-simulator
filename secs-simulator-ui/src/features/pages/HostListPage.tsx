import { useEffect, useMemo, useRef, useState } from 'react';
import type { PanelBaseProps } from '../panels/types';
import { Panel } from '../../shared/ui/Panel';
import { Modal } from '../../shared/ui/Modal';
import { FieldLabel } from '../../shared/ui/FieldLabel';
import { ConfirmModal } from '../../shared/ui/ConfirmModal';
import { DataTable, type Column } from '../../shared/ui/DataTable';
import { hostPhaseLabelFor, hostPhaseTone, type HostsV2State } from '../../state/useHostsV2';
import type { HostV2 } from '../../api';
import { HostTemplatePicker } from '../panels/hostsim/HostTemplatePicker';
import type { HostTemplate } from '../../state/hostTemplates';
import { DEFAULT_REGION } from '../../state/useRegions';
import { deviceStatus } from '../../shared/lib/deviceStatus';
import { readDeviceEndpoint } from '../../state/deviceEndpoint';

/** 列表里的实例 ID：30 位 ULID 没有扫读价值，缩成可辨认的首尾，完整值留在 title。 */
function shortHostId(id: string): string {
  return id.length > 18 ? `${id.slice(0, 12)}…${id.slice(-2)}` : id;
}

/**
 * 主机清单页（设计 §3.4）：与设备清单同构——区域筛选 + 表格 + 新建。
 * 新建只填「名称 + 目标地址 + 端口 + Device ID」（都是实例自己的设置）；
 * 主机模板只提供 Trace / 采集方案，选中后复制进新主机的方案库。
 * 可连续新建任意多台，多台可指向同一地址。
 */
export function HostListPage({
  backend,
  hosts,
  goTo,
  notifier,
  regions,
}: PanelBaseProps & { hosts: HostsV2State }): JSX.Element {
  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  /** 批量操作里逐台的失败原因：一次列全，别只留最后一条。 */
  const [failures, setFailures] = useState<readonly string[]>([]);
  const [regionFilter, setRegionFilter] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** 待确认的删除目标：删主机不可撤销，一律先问一次。 */
  const [deleteTarget, setDeleteTarget] = useState<{ ids: readonly string[]; label: string } | null>(null);

  /* 「快速连接设备」的可选项：已经启动的设备（端口在监听）。
     选一台就能把它的地址/端口/Device ID 一次填好，名称用 host-设备名。 */
  const quickDevices = useMemo(
    () => backend.sessions
      .filter((session) => deviceStatus(session) !== 'stopped')
      .map((session) => ({
        id: session.id,
        label: `${session.device === '' ? session.id : session.device}（${session.id}）`,
      })),
    [backend.sessions],
  );

  /** 读出一台已启动设备的端点：配置没读到就用总览里的端口兜底。 */
  const pickQuickDevice = async (sessionId: string): Promise<{
    name: string; host: string; port: number | null; deviceId: number;
  } | null> => {
    const session = backend.sessions.find((item) => item.id === sessionId);
    if (session === undefined) {
      return null;
    }
    const configName = session.config ?? '';
    const modifiedMs = backend.configList.find((entry) => entry.name === configName)?.modifiedMs ?? 0;
    const endpoint = configName === '' ? null : await readDeviceEndpoint(backend, configName, modifiedMs);
    const port = endpoint?.port ?? backend.overview.find((row) => row.id === sessionId)?.port ?? null;
    /* 绑定到 0.0.0.0 的设备，主机要从回环地址连：0.0.0.0 不是可连接的目标 */
    const host = endpoint === null || endpoint.host === '' || endpoint.host === '0.0.0.0'
      ? '127.0.0.1'
      : endpoint.host;
    return {
      name: `host-${session.device === '' ? session.id : session.device}`,
      host,
      port,
      deviceId: endpoint?.deviceId ?? 0,
    };
  };

  const visible = useMemo(
    () => hosts.hosts.filter((host) => (
      regionFilter === '' || (regions?.hostRegion(host.id) ?? DEFAULT_REGION) === regionFilter
    )),
    [hosts.hosts, regionFilter, regions],
  );

  /* 勾选只认当前看得见的行：筛选一变，勾中的隐藏行不该继续参与批量动作 */
  const selectedRows = useMemo(
    () => visible.filter((host) => selected.has(host.id)),
    [visible, selected],
  );
  const allSelected = visible.length > 0 && selectedRows.length === visible.length;
  const someSelected = selectedRows.length > 0 && !allSelected;

  /** 逐台跑一遍批量动作，边跑边报进度；单台失败只记账不中断。 */
  const runBatch = async (label: string, targets: readonly HostV2[], step: (host: HostV2) => Promise<void>) => {
    if (targets.length === 0) {
      notifier.info(`选中的主机没有需要${label}的`);
      return;
    }
    setBusy(true);
    let done = 0;
    let failed = 0;
    /* 逐台记下失败原因：只留最后一条的话，批量失败 5 台时用户只看得见 1 台的原因 */
    const failures: string[] = [];
    try {
      for (let index = 0; index < targets.length; index += 1) {
        setProgress(`${label} ${index + 1}/${targets.length}`);
        try {
          await step(targets[index]);
          done += 1;
        } catch (e) {
          failed += 1;
          const host = targets[index];
          const who = host.name.trim() === '' ? host.id : host.name;
          failures.push(`${who}：${(e as Error).message}`);
        }
      }
      setFailures(failures);
      if (done === 0) {
        notifier.warn(`没有一台主机${label}成功`, failed > 0 ? `${failed} 台失败，原因见下方列表` : '');
      } else {
        notifier.success(`已${label} ${done} 台主机`, failed > 0 ? `${failed} 台失败，原因见下方列表` : '');
      }
      setSelected(new Set());
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const columns: Column<HostV2>[] = [
    {
      key: 'select',
      header: '选择',
      width: '46px',
      className: 'select-column',
      /* 表头本身就是"全选"：勾上=全选当前筛选结果，再点=清空 */
      headerContent: (
        <input
          type="checkbox"
          checked={allSelected}
          ref={(element) => {
            if (element !== null) {
              element.indeterminate = someSelected;
            }
          }}
          onChange={() => setSelected(allSelected ? new Set() : new Set(visible.map((host) => host.id)))}
          onClick={(event) => event.stopPropagation()}
          aria-label="全选 / 清空"
          title="勾选=全选当前筛选结果，再点=清空"
        />
      ),
      render: (row) => (
        <input
          type="checkbox"
          checked={selected.has(row.id)}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            const next = new Set(selected);
            if (event.target.checked) {
              next.add(row.id);
            } else {
              next.delete(row.id);
            }
            setSelected(next);
          }}
          aria-label={`选择 ${row.id}`}
        />
      ),
    },
    {
      key: 'id',
      header: '实例',
      sortValue: (row) => row.id,
      render: (row) => (
        <button type="button" className="link" onClick={() => goTo?.(`host-open:${row.id}`)} title={row.id}>
          <span className="mono">{shortHostId(row.id)}</span>
        </button>
      ),
    },
    { key: 'name', header: '名称', sortValue: (row) => row.name },
    {
      key: 'region',
      header: '区域',
      sortValue: (row) => regions?.hostRegion(row.id) ?? DEFAULT_REGION,
      render: (row) => {
        if (regions === undefined) {
          return <span className="hint-inline">{DEFAULT_REGION}</span>;
        }
        return (
          <select
            className="region-cell"
            value={regions.hostRegion(row.id)}
            aria-label={`${row.name} 的区域`}
            title="修改这台主机所属的区域，左侧菜单会跟着重新归类"
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => regions.setHostRegion(row.id, event.target.value)}
          >
            {regions.names.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        );
      },
    },
    {
      key: 'phase',
      header: '状态',
      sortValue: (row) => row.phase,
      render: (row) => (
        <span className={`badge tone-${hostPhaseTone(row.phase)}`}>{hostPhaseLabelFor(row)}</span>
      ),
    },
    {
      key: 'target',
      header: '目标',
      sortValue: (row) => row.target,
      render: (row) => <span className="mono">{row.target}</span>,
    },
    { key: 'deviceId', header: 'Device ID', sortValue: (row) => row.deviceId },
    {
      key: 'revision',
      header: '设置版本 / 生效版本',
      sortValue: (row) => row.settingRevision,
      render: (row) => (
        <span className="mono">
          v{row.settingRevision} / {row.open ? `v${row.appliedRevision}` : '—'}
        </span>
      ),
    },
    {
      key: 'error',
      header: '最后错误',
      sortValue: (row) => row.lastError ?? '',
      render: (row) => (row.lastError
        ? <span className="danger" title={row.lastError}>{row.lastError}</span>
        : row.phase === 'FAILED'
          ? <span className="danger">连接未建立：目标端口未监听或网络不可达</span>
          : <span className="hint-inline">—</span>),
    },
    {
      key: 'actions',
      header: '操作',
      /* 窗口窄到要横向滚时，「操作」钉在右缘：不用先滚到最右才看得见按钮 */
      sticky: 'end',
      render: (row) => (
        <div className="row-actions">
          {row.open ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                hosts.disconnect(row.id)
                  .catch((e: Error) => setError(e.message))
                  .finally(() => setBusy(false));
              }}
            >
              断开
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void hosts.connect(row.id).catch((e: Error) => setError(e.message)).finally(() => setBusy(false));
              }}
            >
              连接
            </button>
          )}
          <button type="button" onClick={() => goTo?.(`host-open:${row.id}`)}>
            详情
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy}
            title={row.open ? '删除会先断开连接' : '删除主机实例'}
            onClick={() => setDeleteTarget({ ids: [row.id], label: `主机「${row.name}」` })}
          >
            删除
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="panel-stack">
      {/* 标题行与顶部统计卡都已删除：一页只剩"一行操作 + 一张表" */}
      <Panel id="panel-hosts-v2" title="主机清单" headless>
        {error !== '' && <p className="inline-note danger">{error}</p>}
        {failures.length > 0 && (
          <ul className="problems">
            {failures.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        <DataTable
          tableKey="hosts-v2"
          tableLabel="主机清单"
          columns={columns}
          rows={visible}
          rowKey={(row) => row.id}
          searchPlaceholder="搜索实例 id / 名称 / 目标"
          /* 首轮清单还没回来：显示骨架而不是"还没有主机实例"。 */
          loading={!hosts.loaded}
          emptyText="还没有主机实例。点「＋ 新建主机」填目标地址，可选模板套用方案。"
          toolbar={
            <>
              <label className="field region-filter">
                <span>区域</span>
                <select
                  value={regionFilter}
                  aria-label="按区域筛选主机"
                  onChange={(event) => setRegionFilter(event.target.value)}
                >
                  <option value="">全部区域</option>
                  {(regions?.names ?? [DEFAULT_REGION]).map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </label>
            </>
          }
          /* 动作靠右：筛选是"改看什么"，按钮是"改做什么"，两件事分开站 */
          toolbarEnd={
            <>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => setCreateOpen(true)}
                title="新建一台主机：填写目标地址与端口，可选主机模板套用方案"
              >
                ＋ 新建主机
              </button>
              <button
                type="button"
                disabled={selectedRows.length === 0 || busy}
                title="对选中的主机逐台建立连接（已经连上的跳过）"
                onClick={() => void runBatch('连接', selectedRows.filter((row) => !row.open),
                  (row) => hosts.connect(row.id))}
              >
                批量连接
              </button>
              <button
                type="button"
                disabled={selectedRows.length === 0 || busy}
                title="对选中的主机逐台断开连接（没连上的跳过）"
                onClick={() => void runBatch('断开', selectedRows.filter((row) => row.open),
                  (row) => hosts.disconnect(row.id))}
              >
                批量断开
              </button>
              <button
                type="button"
                className="danger"
                disabled={selectedRows.length === 0 || busy}
                title="删除选中的主机实例：连着的先断开再删"
                onClick={() => setDeleteTarget({
                  ids: selectedRows.map((row) => row.id),
                  label: `选中的 ${selectedRows.length} 台主机`,
                })}
              >
                批量删除
              </button>
              {/* 选中数量与批量进度：只在有勾选或正在批量时出现，不占常驻版面 */}
              {busy && progress !== '' ? (
                <span className="table-selection">{progress}</span>
              ) : selectedRows.length > 0 ? (
                <span className="table-selection">已选 {selectedRows.length} 台</span>
              ) : null}
            </>
          }
          exportColumns={[
            { header: '实例', value: (row) => row.id },
            { header: '名称', value: (row) => row.name },
            { header: '区域', value: (row) => regions?.hostRegion(row.id) ?? DEFAULT_REGION },
            { header: '状态', value: (row) => hostPhaseLabelFor(row) },
            { header: '目标', value: (row) => row.target },
            { header: 'Device ID', value: (row) => row.deviceId },
          ]}
        />
      </Panel>

      <CreateHostModal
        open={createOpen}
        templates={hosts.templates}
        quickDevices={quickDevices}
        onPickDevice={pickQuickDevice}
        regionNames={regions?.names ?? [DEFAULT_REGION]}
        existing={hosts.hosts}
        busy={busy}
        onClose={() => setCreateOpen(false)}
        onCreate={async ({ region, newRegion, ...request }) => {
          setBusy(true);
          setError('');
          try {
            /* 新增只建实例，不建链；连接在清单的动作列里点 */
            const hostId = await hosts.create({ ...request, connect: false });
            const target = newRegion.trim() === '' ? region : newRegion.trim();
            if (target !== '') {
              regions?.addRegion(target);
              regions?.setHostRegion(hostId, target);
            }
            /* 建完留在清单里：一次要建好几台主机，跳进详情页反而挡路（2026-11-20 用户反馈）。
               新主机已经在刷新后的列表里，要看细节点行尾「详情」。 */
            setCreateOpen(false);
            const named = request.name?.trim() ?? '';
            notifier.success(
              named === '' ? '已新建主机' : `已新建主机「${named}」`,
              `${request.host}:${request.port} · 未连接，可在清单点「连接」`,
            );
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      />

      {/* 删除确认：删主机不可撤销，单个和批量都先问一次 */}
      <ConfirmModal
        open={deleteTarget !== null}
        title="删除主机"
        danger
        confirmLabel="删除"
        message={deleteTarget === null ? '' : `确定删除${deleteTarget.label}？连着的会先断开再删；主机上的方案与设置一并消失，不可恢复。`}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget === null) {
            return;
          }
          const ids = deleteTarget.ids;
          setDeleteTarget(null);
          void runBatch(
            '删除',
            hosts.hosts.filter((host) => ids.includes(host.id)),
            async (row) => {
              /* 后端不接受删除还连着的主机：先断开再删 */
              if (row.open) {
                await hosts.disconnect(row.id);
              }
              await hosts.remove(row.id);
            },
          );
        }}
      />
    </div>
  );
}

/** 新建主机弹窗：实例目标信息 + 快速连接设备 + 可选的主机模板方案包。 */
function CreateHostModal({
  open,
  templates,
  quickDevices,
  onPickDevice,
  regionNames,
  existing,
  busy,
  onClose,
  onCreate,
}: {
  open: boolean;
  templates: HostsV2State['templates'];
  /** 可一键接管的设备：已经启动（端口在监听）的那些。 */
  quickDevices: readonly { id: string; label: string }[];
  /** 读出一台设备的地址/端口/Device ID；读不到返回 null。 */
  onPickDevice: (sessionId: string) => Promise<{
    name: string; host: string; port: number | null; deviceId: number;
  } | null>;
  regionNames: readonly string[];
  /** 已在册的主机：名称不能重名，同一个 IP 的端口不能重复。 */
  existing: readonly HostV2[];
  busy: boolean;
  onClose: () => void;
  onCreate: (request: {
    name?: string; host: string; port: number; deviceId?: number; template?: HostTemplate;
    region: string; newRegion: string;
    /** 协议：hsms-ss（缺省）或 secs1-tcp。 */
    protocol?: string;
  }) => void;
}): JSX.Element {
  const [name, setName] = useState('host');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5000');
  const [deviceId, setDeviceId] = useState('0');
  const [protocol, setProtocol] = useState('hsms-ss');
  const [templateId, setTemplateId] = useState('');
  const [region, setRegion] = useState(DEFAULT_REGION);
  const [newRegion, setNewRegion] = useState('');
  const [quickId, setQuickId] = useState('');
  const [picking, setPicking] = useState(false);
  const selectedTemplate = templates.find((item) => item.id === templateId);

  /* 每次打开都先给一组"不撞车"的默认值：名称不与已有主机重名、端口避开
     同一 IP 上已占用的（查重规则见下面 nameError / targetError）。 */
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      const takenNames = new Set(existing.map((item) => item.name.trim().toLowerCase()));
      let suggestion = 'host';
      for (let index = 2; takenNames.has(suggestion.toLowerCase()); index += 1) {
        suggestion = `host-${index}`;
      }
      const takenTargets = new Set(existing.map((item) => item.target.trim()));
      let freePort = Number(port);
      if (!Number.isInteger(freePort) || freePort < 1 || freePort > 65535) {
        freePort = 5000;
      }
      while (takenTargets.has(`${host.trim()}:${freePort}`) && freePort < 65535) {
        freePort += 1;
      }
      if (takenNames.has(name.trim().toLowerCase())) {
        setName(suggestion);
      }
      setPort(String(freePort));
    }
    wasOpen.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existing]);

  /** 选一台设备：把名称/目标/端口/Device ID 一次填好，之后仍可手改。 */
  const applyQuickDevice = async (sessionId: string) => {
    setQuickId(sessionId);
    if (sessionId === '') {
      return;
    }
    setPicking(true);
    try {
      const picked = await onPickDevice(sessionId);
      if (picked === null) {
        return;
      }
      setName(picked.name);
      setHost(picked.host);
      setPort(picked.port === null ? '' : String(picked.port));
      setDeviceId(String(picked.deviceId));
    } finally {
      setPicking(false);
    }
  };

  /* 建之前就把两种撞车挡在弹框里（2026-11-20 用户要求）：
     1) 名称不能重复——清单里两行同名的"哪台是哪台"分不出来；
     2) 同一个 IP 上端口不能重复——同一个地址同一端口建两条链路没有意义。 */
  const trimmedName = name.trim();
  const hostKey = host.trim();
  const portNumber = Number(port);
  const portOk = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
  const targetKey = `${hostKey}:${portNumber}`;
  const nameClash = existing.find((item) => item.name.trim().toLowerCase() === trimmedName.toLowerCase());
  const targetClash = existing.find((item) => item.target.trim() === targetKey);
  const nameError = trimmedName === ''
    ? '主机名称不能为空'
    : nameClash !== undefined ? `名称「${trimmedName}」已被占用，换一个` : '';
  const targetError = hostKey !== '' && portOk && targetClash !== undefined
    ? `同一个 IP 的端口不能重复：${targetKey} 已被「${targetClash.name}」占用`
    : '';
  const portError = portOk
    ? ''
    : port.trim() === '' ? '请填写端口（1–65535）' : `端口 ${port} 超出范围，应为 1–65535 的整数`;
  const deviceIdNumber = Number(deviceId);
  const deviceIdOk = deviceId.trim() !== '' && Number.isInteger(deviceIdNumber)
    && deviceIdNumber >= 0 && deviceIdNumber <= 32767;
  const deviceIdError = deviceIdOk
    ? ''
    : `Device ID 应为 0–32767 的整数，当前为「${deviceId}」`;
  const valid = hostKey !== '' && portOk && deviceIdOk
    && nameError === '' && targetError === '';

  return (
    <Modal
      open={open}
      title="新建主机"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>取消</button>
          <button
            type="button"
            className="primary"
            disabled={busy || !valid}
            title={valid ? '创建这台主机（留在清单里，不跳转）' : (nameError || targetError || portError || deviceIdError || '请把名称、目标地址、端口和 Device ID 填对')}
            onClick={() => onCreate({
              name: trimmedName === '' ? undefined : trimmedName,
              host: hostKey,
              port: portNumber,
              deviceId: Number(deviceId) || 0,
              protocol,
              template: selectedTemplate,
              region,
              newRegion,
            })}
          >
            创建
          </button>
        </>
      }
    >
      <div className="session-form modal-form">
        {templates.length > 0 && (
          <HostTemplatePicker
            templates={templates}
            value={templateId}
            onChange={(template) => setTemplateId(template?.id ?? '')}
          />
        )}
        {/* 一线操作：已经启动的设备直接拿来当目标，省掉抄地址/端口/Device ID */}
        <label className="field modal-field">
          <FieldLabel
            text="快速连接设备"
            help="选一台已经启动的设备：目标地址、端口、Device ID 按它的配置填好，名称用 host-设备名；填完仍可手改。"
          />
          <select
            value={quickId}
            disabled={picking}
            aria-label="快速连接设备"
            onChange={(event) => void applyQuickDevice(event.target.value)}
          >
            <option value="">
              {quickDevices.length === 0 ? '— 没有已启动的设备 —' : '— 手动填写 —'}
            </option>
            {quickDevices.map((device) => (
              <option key={device.id} value={device.id}>{device.label}</option>
            ))}
          </select>
        </label>
        <label className="field modal-field">
          <FieldLabel text="名称" help="实例列表里显示的名字；不能与已有主机重名，多台主机各起一个好认的。" />
          <input
            value={name}
            aria-label="主机名称"
            aria-invalid={nameError !== ''}
            onChange={(event) => setName(event.target.value)}
          />
          {nameError !== '' && <span className="modal-field-error">{nameError}</span>}
        </label>
        <label className="field modal-field">
          <FieldLabel
            text="协议"
            help="与设备通信的协议：HSMS-SS（SEMI E37.1，默认）或 SECS-I over TCP（SEMI E4）；须与设备侧配置一致。"
          />
          <select value={protocol} onChange={(event) => setProtocol(event.target.value)} aria-label="协议">
            <option value="hsms-ss">HSMS-SS（SEMI E37.1）</option>
            <option value="secs1-tcp">SECS-I over TCP（SEMI E4）</option>
          </select>
        </label>
        <label className="field modal-field">
          <FieldLabel
            text="目标地址"
            help="设备或第三方模拟器的 IP / 主机名；清空则禁用创建。同一个 IP 上端口不能重复：同一地址同一端口只能有一台主机。"
          />
          <input value={host} onChange={(event) => setHost(event.target.value)} />
        </label>
        <label className="field modal-field">
          <FieldLabel text="端口" help="目标设备的监听端口（1–65535，HSMS / SECS-I 都走这个 TCP 端口）。同一个 IP 上的端口不能与已有主机重复。" />
          <input
            type="number"
            min={1}
            max={65535}
            value={port}
            aria-label="端口"
            aria-invalid={targetError !== '' || portError !== ''}
            onChange={(event) => setPort(event.target.value)}
          />
          {portError !== '' && <span className="modal-field-error">{portError}</span>}
          {targetError !== '' && <span className="modal-field-error">{targetError}</span>}
          <span className="field-constraint">范围 1–65535；同一 IP 下不能与其他主机重复，且须与设备监听端口一致。</span>
        </label>
        <label className="field modal-field">
          <FieldLabel text="Device ID" help="目标设备的 Device ID（0–32767，HSMS / SECS-I 通用），两侧必须一致。" />
          <input type="number" min={0} max={32767} value={deviceId}
            aria-label="Device ID" aria-invalid={!deviceIdOk}
            onChange={(event) => setDeviceId(event.target.value)} />
          {deviceIdError !== '' && <span className="modal-field-error">{deviceIdError}</span>}
          <span className="field-constraint">范围 0–32767；必须与设备侧配置的 Device ID 完全一致，否则会话建立后被拒绝。</span>
        </label>
        <label className="field modal-field">
          <FieldLabel text="所属区域" help="主机归入的区域分组，用于列表筛选与侧栏归类。" />
          <select value={region} onChange={(event) => setRegion(event.target.value)} aria-label="所属区域">
            {regionNames.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label className="field modal-field">
          <FieldLabel text="新建区域（可选）" help="填了就新建一个区域并把主机归入，优先于上面选择的区域。" />
          <input
            value={newRegion}
            onChange={(event) => setNewRegion(event.target.value)}
            placeholder="填了就建新区域并归入"
            aria-label="新建区域"
          />
        </label>
      </div>
    </Modal>
  );
}
