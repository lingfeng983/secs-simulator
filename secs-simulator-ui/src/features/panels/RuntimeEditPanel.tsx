import { useCallback, useEffect, useMemo, useState } from 'react';
import { DataTable, type Column } from '../../shared/ui/DataTable';
import { Modal } from '../../shared/ui/Modal';
import { ConfirmModal } from '../../shared/ui/ConfirmModal';
import { Panel } from '../../shared/ui/Panel';
import type { Catalog, RuntimeCatalogKind, RuntimeCatalogPayload } from '../../api';
import type { PanelBaseProps } from './types';

/** 目录种类的人话名字。 */
const KIND_LABEL: Record<RuntimeCatalogKind, string> = {
  svid: '状态变量',
  report: '报告',
  ceid: '采集事件',
};

/** SVID 支持的数据类型（与后端 ValueType 一致）。 */
const SVID_TYPES = ['U1', 'U2', 'U4', 'U8', 'I1', 'I2', 'I4', 'I8', 'F4', 'F8', 'ASCII', 'BOOLEAN', 'BINARY'];

/** 表格行：三种目录摊平成同一形状，切换页签不用换表。 */
interface RuntimeRow {
  kind: RuntimeCatalogKind;
  id: number;
  slot: string;
  owner: string;
  detail: string;
  source: string;
  pinned?: boolean;
  /** SVID 的数据类型与单位（编辑时回填）。 */
  type?: string;
  unit?: string;
  /** 报告引用的 SVID / CEID 引用的报告（编辑时回填）。 */
  refs?: number[];
}

/** 编辑弹框里的原始输入（全是字符串，提交前再校验）。 */
interface EntryDraft {
  id: string;
  slot: string;
  owner: string;
  refs: string;
  type: string;
  unit: string;
}

/** 逗号/空白分隔的编号列表；有空项或非法值返回 null。 */
function parseIds(text: string): number[] | null {
  const pieces = text.split(/[\s,，]+/).filter((piece) => piece !== '');
  const result: number[] = [];
  for (const piece of pieces) {
    const value = Number(piece);
    if (!Number.isInteger(value) || value < 1) {
      return null;
    }
    result.push(value);
  }
  return result;
}

/** 状态码 → 人话；运行时不存在的 404 与编号冲突的 409 要分开说。 */
function editMessage(action: string, status: number): { ok: boolean; text: string } {
  if (status >= 200 && status < 300) {
    return { ok: true, text: `${action}成功` };
  }
  if (status === 404) {
    return { ok: false, text: `${action}失败：设备没有在运行，或这一条已经不存在` };
  }
  if (status === 409) {
    return { ok: false, text: `${action}失败：编号已被占用` };
  }
  if (status === 400) {
    return { ok: false, text: `${action}失败：填写的内容不合法（编号、槽位和引用都要填对）` };
  }
  return { ok: false, text: `${action}失败（HTTP ${status}）` };
}

/**
 * 运行区·临时改动：不用重启就能改目录（CEID / RPTID / SVID）与设定 SVID 的值。
 *
 * <p>配置区改的是"这台设备是什么"，保存后要重载才生效；这一页改的是"当前运行
 * 先这样跑"，落在 runtime.db 的覆盖层，重载/重启后按配置恢复。两者刻意分开：
 * 现场排查需要临时把某个值钉住，不能为此改配置文件并在下次启动后忘了改回来。</p>
 */
export function RuntimeEditPanel({ backend, notifier, sessionId }: PanelBaseProps & { sessionId: string }): JSX.Element {
  const client = backend.client;
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [kind, setKind] = useState<RuntimeCatalogKind>('svid');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ kind: RuntimeCatalogKind; key: number | null; initial: EntryDraft } | null>(null);
  const [deleting, setDeleting] = useState<RuntimeRow | null>(null);
  /** 每行的「设定值」输入；不预填，点了设定才写。 */
  const [pinDrafts, setPinDrafts] = useState<Record<number, string>>({});
  /** 正在进入「设定值」编辑态的 SVID 行：只有这一行显示输入框与保存/取消。 */
  const [pinEditingId, setPinEditingId] = useState<number | null>(null);

  const reload = useCallback(async () => {
    if (client === null || sessionId === '') {
      return;
    }
    try {
      const next = await client.catalog(sessionId);
      setCatalog(next);
      setLoadError('');
    } catch (error) {
      setLoadError((error as Error).message ?? '拉取目录失败');
    } finally {
      setLoaded(true);
    }
  }, [client, sessionId]);

  useEffect(() => {
    setCatalog(null);
    setLoaded(false);
    setLoadError('');
    void reload();
  }, [reload]);

  const rows = useMemo<RuntimeRow[]>(() => {
    if (catalog === null) {
      return [];
    }
    if (kind === 'svid') {
      return catalog.svids.map((item) => ({
        kind,
        id: item.svid,
        slot: item.slot,
        owner: item.owner,
        detail: `${item.type}${item.unit === '' ? '' : ` · ${item.unit}`}`,
        source: '本地配置',
        pinned: item.pinned === true,
        type: item.type,
        unit: item.unit,
      }));
    }
    if (kind === 'report') {
      return catalog.reports.map((item) => ({
        kind,
        id: item.rptid,
        slot: item.slot,
        owner: item.owner,
        detail: item.svids.length === 0 ? '引用 0 个 SVID' : `SVID：${item.svids.join(', ')}`,
        source: item.source === 'host' ? '主机定义' : '本地配置',
        refs: item.svids,
      }));
    }
    return catalog.ceids.map((item) => ({
      kind,
      id: item.ceid,
      slot: item.slot,
      owner: item.owner,
      detail: item.reports.length === 0 ? '引用 0 个报告' : `报告：${item.reports.join(', ')}`,
      source: item.source === 'host' ? '主机定义' : '本地配置',
      refs: item.reports,
    }));
  }, [catalog, kind]);

  const runEdit = async (action: string, run: () => Promise<number>) => {
    if (client === null) {
      return;
    }
    setBusy(true);
    try {
      const status = await run();
      const { ok, text } = editMessage(action, status);
      if (ok) {
        notifier.success(text);
      } else {
        notifier.error(text);
      }
      await reload();
    } catch (error) {
      notifier.error(`${action}失败`, (error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitEntry = (payload: RuntimeCatalogPayload, key: number | null) => {
    if (client === null) {
      return;
    }
    const action = key === null ? '新增' : '修改';
    void runEdit(`${action}${KIND_LABEL[kind]} ${payload.id}`, () => (
      key === null
        ? client.addCatalogEntry(sessionId, kind, payload)
        : client.updateCatalogEntry(sessionId, kind, key, payload)
    )).then(() => setEditing(null));
  };

  const pinValue = (row: RuntimeRow) => {
    if (client === null) {
      return;
    }
    /* 数字输入框里敲了非数字会读成空串：Number('') = 0，不拦就会把值设成 0 */
    const text = (pinDrafts[row.id] ?? '').trim();
    const value = Number(text);
    if (text === '' || !Number.isFinite(value)) {
      notifier.error('设定值必须是数字', '例如 12.5；设定后这个变量不再按配置的值定义变化');
      return;
    }
    void runEdit(`设定 SVID ${row.id}`, () => client.pinSvidValue(sessionId, row.id, value)).then(() => setPinEditingId(null));
  };

  const unpinValue = (row: RuntimeRow) => {
    if (client === null) {
      return;
    }
    void runEdit(`取消设定 SVID ${row.id}`, () => client.unpinSvidValue(sessionId, row.id));
  };

  const columns: Column<RuntimeRow>[] = [
    {
      key: 'id',
      header: '编号',
      width: '90px',
      sortValue: (row) => row.id,
      render: (row) => <span className="mono">{row.id}</span>,
    },
    { key: 'slot', header: '槽位', width: '130px', sortValue: (row) => row.slot, render: (row) => row.slot || '—' },
    { key: 'owner', header: '所属', width: '100px', sortValue: (row) => row.owner, render: (row) => row.owner || '—' },
    { key: 'detail', header: '定义', sortValue: (row) => row.detail, render: (row) => row.detail },
    { key: 'source', header: '来源', width: '90px', render: (row) => row.source },
  ];
  if (kind === 'svid') {
    columns.push({
      key: 'pinState',
      header: '设定状态',
      width: '110px',
      sortValue: (row) => (row.pinned ? '已设定' : '未设定'),
      render: (row) => (row.pinned ? <span className="badge tone-warn">已设定</span> : <span className="hint-inline">未设定</span>),
    });
  }
  columns.push({
    key: 'actions',
    header: '操作',
    width: '230px',
    render: (row) => {
      const pinning = kind === 'svid' && pinEditingId === row.id;
      return (
        <div className="row-actions">
          {kind === 'svid' && !pinning && (
            <button
              type="button"
              disabled={busy}
              title="临时固定这个 SVID 的值（设定后不再随曲线变化）"
              onClick={() => {
                setPinDrafts((previous) => ({ ...previous, [row.id]: '' }));
                setPinEditingId(row.id);
              }}
            >
              设定值
            </button>
          )}
          {pinning && (
            <>
              <input
                type="number"
                step="any"
                aria-label={`SVID ${row.id} 的设定值`}
                value={pinDrafts[row.id] ?? ''}
                placeholder="数值"
                disabled={busy}
                onChange={(event) => setPinDrafts((previous) => ({ ...previous, [row.id]: event.target.value }))}
              />
              <button type="button" className="primary" disabled={busy} onClick={() => pinValue(row)}>保存</button>
              <button type="button" disabled={busy} onClick={() => setPinEditingId(null)}>取消</button>
            </>
          )}
          {kind === 'svid' && !pinning && row.pinned === true && (
            <button type="button" disabled={busy} title="取消设定，恢复按配置定义变化" onClick={() => unpinValue(row)}>取消设定</button>
          )}
          {!pinning && (
            <>
              <button
                type="button"
                disabled={busy}
                title="修改这条目录定义的槽位、类型或引用"
                onClick={() => setEditing({
                  kind: row.kind,
                  key: row.id,
                  initial: {
                    id: String(row.id),
                    slot: row.slot,
                    owner: row.owner,
                    refs: (row.refs ?? []).join(', '),
                    type: row.type ?? '',
                    unit: row.unit ?? '',
                  },
                })}
              >
                编辑
              </button>
              <button type="button" className="danger" disabled={busy} onClick={() => setDeleting(row)}>删除</button>
            </>
          )}
        </div>
      );
    },
  });

  const hint = client === null
    ? '后端不可达，暂时不能改。'
    : '这些改动只作用于当前运行，重载或重启后按配置恢复；要长期保留请到配置区修改并保存。';

  return (
    <div className="panel-stack">
      <Panel id="panel-runtime-edits" title="临时改动" headless>
        <p className="hint">{hint}</p>
        {loadError !== '' && <p className="hint">目录拉取失败：{loadError}。改动前请确认设备已经启动。</p>}
        <div className="row-actions" role="group" aria-label="目录种类">
          {(Object.keys(KIND_LABEL) as RuntimeCatalogKind[]).map((item) => (
            <button
              key={item}
              type="button"
              className={item === kind ? 'primary' : undefined}
              onClick={() => setKind(item)}
            >
              {KIND_LABEL[item]}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing({
              kind,
              key: null,
              initial: {
                id: '',
                slot: '',
                owner: '',
                refs: '',
                type: kind === 'svid' ? 'F4' : '',
                unit: '',
              },
            })}
          >
            ＋ 新增{KIND_LABEL[kind]}
          </button>
        </div>
        <DataTable
          tableKey={`runtime-edits-${kind}`}
          columns={columns}
          rows={rows}
          rowKey={(row) => `${row.kind}:${row.id}`}
          searchPlaceholder="搜索编号 / 槽位 / 所属"
          searchText={(row) => `${row.id} ${row.slot} ${row.owner} ${row.detail}`}
          emptyText={loaded ? `当前运行里没有${KIND_LABEL[kind]}。` : '正在读取目录…'}
        />
      </Panel>

      {editing !== null && (
        <RuntimeEntryModal
          kind={editing.kind}
          fixedId={editing.key !== null}
          initial={editing.initial}
          busy={busy}
          onClose={() => setEditing(null)}
          onSubmit={(draft) => {
            const id = Number(draft.id);
            if (!Number.isInteger(id) || id < 1) {
              notifier.error('编号必须是正整数');
              return;
            }
            if (draft.slot.trim() === '') {
              notifier.error('槽位不能为空', '槽位是这条定义在配置里的名字，例如 UNIT1');
              return;
            }
            const owner = draft.owner.trim();
            if (editing.kind === 'svid') {
              submitEntry({
                id,
                slot: draft.slot.trim(),
                owner,
                type: draft.type,
                unit: draft.unit.trim(),
              }, editing.key);
              return;
            }
            const refs = parseIds(draft.refs);
            if (refs === null) {
              notifier.error(editing.kind === 'report' ? 'SVID 列表不合法' : '报告列表不合法', '用逗号分隔正整数，例如 1001,1002');
              return;
            }
            if (editing.kind === 'report') {
              submitEntry({ id, slot: draft.slot.trim(), owner, svids: refs }, editing.key);
            } else {
              submitEntry({ id, slot: draft.slot.trim(), owner, reports: refs }, editing.key);
            }
          }}
        />
      )}

      <ConfirmModal
        open={deleting !== null}
        title={`删除${deleting === null ? '' : KIND_LABEL[deleting.kind]}`}
        danger
        confirmLabel="删除"
        message={deleting === null
          ? ''
          : `确定在当前运行里删除「${deleting.slot || deleting.id}」（编号 ${deleting.id}）？重载后按配置恢复；引用它的定义需要另行调整。`}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (client === null || deleting === null) {
            return;
          }
          const target = deleting;
          setDeleting(null);
          void runEdit(`删除${KIND_LABEL[target.kind]} ${target.id}`,
            () => client.removeCatalogEntry(sessionId, target.kind, target.id));
        }}
      />
    </div>
  );
}

/**
 * 新增/修改一条目录定义的弹框。
 *
 * <p>只收输入与做字段级校验；编号冲突、设备没运行这类要问后端的错误
 * 留给提交结果去说。</p>
 */
function RuntimeEntryModal({
  kind,
  fixedId,
  initial,
  busy,
  onClose,
  onSubmit,
}: {
  kind: RuntimeCatalogKind;
  fixedId: boolean;
  initial: EntryDraft;
  busy: boolean;
  onClose: () => void;
  onSubmit: (draft: EntryDraft) => void;
}): JSX.Element {
  const [draft, setDraft] = useState<EntryDraft>(initial);
  const set = (patch: Partial<EntryDraft>) => setDraft((previous) => ({ ...previous, ...patch }));

  return (
    <Modal
      open
      title={`${fixedId ? '修改' : '新增'}${KIND_LABEL[kind]}`}
      hint="只作用于当前运行；重载或重启后按配置恢复。"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>取消</button>
          <button type="button" className="primary" disabled={busy} onClick={() => onSubmit(draft)}>
            {busy ? '提交中…' : '确定'}
          </button>
        </>
      }
    >
      <div className="form-row">
        <label className="field">
          编号
          <input
            type="number"
            min={1}
            value={draft.id}
            disabled={fixedId}
            onChange={(event) => set({ id: event.target.value })}
          />
        </label>
        <label className="field">
          槽位
          <input value={draft.slot} onChange={(event) => set({ slot: event.target.value })} />
        </label>
        <label className="field">
          所属
          <input value={draft.owner} placeholder="留空 = 设备级" onChange={(event) => set({ owner: event.target.value })} />
        </label>
      </div>
      {kind === 'svid' && (
        <div className="form-row">
          <label className="field">
            数据类型
            <select value={draft.type} onChange={(event) => set({ type: event.target.value })}>
              {SVID_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
          <label className="field">
            单位
            <input value={draft.unit} onChange={(event) => set({ unit: event.target.value })} />
          </label>
        </div>
      )}
      {kind !== 'svid' && (
        <div className="form-row">
          <label className="field">
            {kind === 'report' ? '引用的 SVID' : '引用的报告'}
            <input
              value={draft.refs}
              placeholder="用逗号分隔，例如 1001,1002"
              onChange={(event) => set({ refs: event.target.value })}
            />
          </label>
        </div>
      )}
    </Modal>
  );
}
