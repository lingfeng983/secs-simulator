import type { ReactNode } from 'react';
import { Panel } from '../../shared/ui/Panel';
import { ConfirmModal } from '../../shared/ui/ConfirmModal';
import { MissingSection } from '../../shared/ui/MissingSection';
import { editDocument, isJsonObject, parseConfigDocument, type JsonObject } from '../editors/templateConfig';
import { useConfigDraft, type DraftConfirm, type PendingEffect } from '../../state/useConfigDraft';
import { useEditingClaim } from '../../state/useEditingClaim';
import type { ConfigSectionName } from '../../api';
import type { BackendController } from '../../state/useBackend';

type Edit = (mutate: (root: JsonObject) => void) => void;

/** Shell 传给内容区的编辑上下文：解析结果 + 整文档编辑函数 + 草稿原文 + 直接保存。 */
export interface ConfigEditContext {
  root: JsonObject;
  edit: Edit;
  /** 当前草稿原文（未保存的表单改动已在其中），供草稿级预览等场景。 */
  text: string;
  /** 行内动作（新建/删除确认后）直接落盘：只提交本页拥有的段。 */
  save: () => Promise<void>;
  /** 保存请求在途。 */
  busy: boolean;
  /** 本页拥有的段是否有未保存改动。 */
  dirty: boolean;
}

/**
 * 配置区结构化编辑页的公共外壳：草稿载入 / 保存 / 校验提示，
 * 加上「原文不是合法 JSON」与「无配置来源」两个兜底。
 *
 * <p>变量 / 事件与报告 / 事件计划 / 设备常量等专项页共用同一套纪律：
 * 原文是唯一事实来源，表单改动经 editDocument 写回草稿，保存走
 * useConfigDraft 的统一路径（保存后相关会话自动重载）。</p>
 *
 * <p>2026-11-20：页面上不再常驻「本页有未保存改动 / 其它页 N 段未保存」
 * 提示（未保存与否由页签小圆点表达）。2026-11-23：外壳不再提供顶部动作组——
 * 所有调用方都已经改由页面自己在表单末尾/标题行放「保存」、行内动作确认后
 * 直接调 {@code save()}；「重新载入 / 校验」只属于「全量配置」页。</p>
 */
export function ConfigEditShell({
  backend,
  sessionId,
  configName,
  panelId,
  title,
  sections,
  confirmOnSave,
  children,
  footer,
}: {
  backend: BackendController;
  /** 设备会话 id；缺省用全局 activeSession。 */
  sessionId?: string;
  /** 显式配置名（数据库里还没启动的设备没有会话行，设备页直接给配置文件名）。 */
  configName?: string;
  panelId: string;
  title: string;
  /**
   * 本页拥有哪些配置段（2026-11-18 按页保存）：保存只提交这些段、只让它们生效。
   * 不传 = 整份保存（「全量配置」页的场景，那个页面不走这个外壳）。
   */
  sections?: readonly ConfigSectionName[];
  /** 设备启动中保存会打断运行时的二次确认（连接页用：保存要重建会话）。 */
  confirmOnSave?: { title: string; message: string; confirmLabel: string };
  /** 拿到解析后的根对象与编辑函数；非法 JSON 时不会调用。 */
  children: (context: ConfigEditContext) => ReactNode;
  /**
   * 面板末尾的保存槽（右下角对齐）。
   *
   * <p>以前「保存」各页自己摆：连接配置在表单末尾右下、结构配置与工艺周期挤在
   * 小标题右侧、设备常量干脆没有按钮（行内确认即落盘）。同一个动作在一套配置页里
   * 有三种位置，用户每换一页都要重新找。现在表单型页面统一放这里。</p>
   */
  footer?: (context: ConfigEditContext) => ReactNode;
}): JSX.Element {
  const deviceId = sessionId ?? backend.activeSession;
  const draft = useConfigDraft(backend, deviceId, configName, sections, confirmOnSave);
  /* 打开这页就等于"我在编辑这台设备"：清单里别人能看见（ADR-0023） */
  useEditingClaim(backend, draft.configName);
  /* 2026-11-21：结构段不再有「设备已启动禁保存」守卫——随时可保存，
     结构改动经 applySavedSections 延迟到设备重启后生效。 */
  const parsed = parseConfigDocument(draft.text);

  const edit: Edit = (mutate) => {
    const result = editDocument(draft.text, mutate);
    if (result.ok) {
      draft.setText(result.text);
    }
  };

  const save = (): Promise<void> => draft.save();

  /* 读盘期间的 `text` 还是初值 ''，直接解析空串只会得到
     「配置原文不是合法 JSON：Unexpected end of JSON input」——加载期整屏误报。
     所以先看 status：还没回来 / 文件读不到都各走自己的分支，
     只有真的读到了（ready）才谈得上"解析失败"。 */
  const loading = draft.status === 'idle' || draft.status === 'loading';

  /* 分段配置页统一用顶部状态条：状态 + 放弃 + 唯一「保存」按钮；
     未声明 sections 的调用方（测试或自定义外壳）保留底部 footer 槽。 */
  const unifiedBar = sections !== undefined && draft.configName !== '' && !loading && draft.status !== 'missing' && parsed.ok;

  return (
    <Panel
      id={panelId}
      title={title}
      headless
      actionsAt="top"
      status={
        draft.configName === ''
          ? <span className="state-pill" data-tone="muted">无配置来源</span>
          : unifiedBar
            ? (
              <span className="state-pill" data-tone={draft.dirty ? 'warn' : 'muted'}>
                {draft.dirty ? '有未保存改动' : '已保存'}
              </span>
            )
            : undefined
      }
      actions={
        unifiedBar
          ? (
            <>
              {draft.dirty && (
                <button
                  type="button"
                  disabled={draft.busy}
                  onClick={draft.discardOwned}
                  title="放弃本页未保存的改动，恢复到上次保存的内容"
                >
                  放弃
                </button>
              )}
              <button
                type="button"
                className="primary"
                disabled={!draft.dirty || draft.busy}
                title={draft.dirty ? '保存本页改动（Ctrl+S）' : '本页没有未保存改动'}
                onClick={() => void save()}
              >
                保存
              </button>
            </>
          )
          : undefined
      }
    >
      <DraftConfirmModal draft={draft} />
      {draft.configName === '' ? (
        <p className="hint">这台设备没有配置文件来源（演示会话）。可在「全量配置」页新建一份配置后再编辑。</p>
      ) : loading ? (
        <p className="hint" role="status">正在读取配置…</p>
      ) : draft.status === 'missing' ? (
        <p className="hint">读不到 {draft.configName}，请确认文件是否存在。</p>
      ) : !parsed.ok ? (
        <p className="hint">
          配置原文不是合法 JSON：<code>{parsed.error}</code>。先到「全量配置」页修好原文，表单才能动手。
        </p>
      ) : (
        <>
          {draft.notice !== '' && <p className="inline-note">{draft.notice}</p>}
          <PendingEffectBar draft={draft} />
          {draft.problems.length > 0 && (
            <ul className="problems">
              {draft.problems.map((problem, index) => <li key={index}>{problem}</li>)}
            </ul>
          )}
          {(() => {
            const context: ConfigEditContext = {
              root: parsed.config.root, edit, text: draft.text, save, busy: draft.busy, dirty: draft.dirty,
            };
            return (
              <>
                {children(context)}
                {sections === undefined && footer !== undefined && (
                  <div className="cfg-footer">{footer(context)}</div>
                )}
              </>
            );
          })()}
        </>
      )}
    </Panel>
  );
}

/** 结构化编辑页通用的「equipment 段缺失」兜底：一键插入最小 equipment。 */
export function MissingEquipment({ edit }: { edit: Edit }): JSX.Element {
  return (
    <div className="cfg-section">
      <MissingSection
        title="这份配置还没有 equipment 段"
        detail="设备名、号段与单元都住在这个段里；没有它，参数与事件没有归属的单元。"
        action={
          <button
            type="button"
            onClick={() => edit((draft) => {
              if (!isJsonObject(draft.equipment)) {
                draft.equipment = {
                  name: 'DEV-01',
                  idSpace: { svidBase: 1000, ceidBase: 2000, reportBase: 3000, svidStride: 100, ceidStride: 100, reportStride: 100 },
                  units: [],
                };
              }
            })}
          >
            插入 equipment 段
          </button>
        }
      />
    </div>
  );
}

/**
 * 保存成功但设备还没按新配置跑时，就地给出「应用到运行中 / 重载这台设备」。
 *
 * <p>结构改动不能热应用、设备未生效时原先只有一句提示，用户得自己回到清单里
 * 找「重启」。按钮就放在刚保存的那一页上：能只应用段就给「应用到运行中」，
 * 只能重载就给「重载这台设备」。</p>
 */
export function PendingEffectBar({ draft }: {
  draft: {
    pending: PendingEffect | null;
    busy: boolean;
    reloadDevice: () => Promise<void>;
    applyToRunning: () => Promise<void>;
  };
}): JSX.Element | null {
  const pending = draft.pending;
  if (pending === null) {
    return null;
  }
  return (
    <div className="pending-effect" role="group" aria-label="让改动生效">
      <span className="pending-effect-text">{pending.reason}</span>
      <span className="spacer" aria-hidden="true" />
      {pending.canApply && (
        <button
          type="button"
          onClick={() => void draft.applyToRunning()}
          disabled={draft.busy}
          title="只把刚保存的段应用到正在跑的设备：与主机的连接不断"
        >
          应用到运行中
        </button>
      )}
      <button
        type="button"
        className="primary"
        onClick={() => void draft.reloadDevice()}
        disabled={draft.busy}
        title="按新配置重新装载这台设备：与主机的连接会断开，临时固定的数值与计划启用状态会清掉"
      >
        重载这台设备
      </button>
    </div>
  );
}

/**
 * 草稿的确认框：常量覆盖（守卫 C）与「重新载入会丢改动」共用。
 *
 * <p>不用 {@code window.confirm}（项目统一走 {@link ConfirmModal}），
 * 也顺便让所有配置页的行为一致——包括不走 {@link ConfigEditShell} 的页面。</p>
 */
export function DraftConfirmModal({ draft }: { draft: { confirm: DraftConfirm | null; confirmPending: () => Promise<void>; cancelPending: () => void } }): JSX.Element {
  const pending = draft.confirm;
  return (
    <ConfirmModal
      open={pending !== null}
      title={pending?.title ?? ''}
      message={pending?.message ?? ''}
      confirmLabel={pending?.confirmLabel ?? '确认'}
      danger={pending?.danger ?? false}
      onConfirm={() => void draft.confirmPending()}
      onClose={draft.cancelPending}
    />
  );
}
