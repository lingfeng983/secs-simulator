import { useEffect, useRef, useState } from 'react';
import type { BackendController } from './useBackend';
import type { ConfigSectionEffect, ConfigSectionName } from '../api';
import { parseConfigDocument } from '../features/editors/templateConfig';
import {
  CONFIG_SECTION_NAMES,
  changedSections,
  effectNote,
  sectionLabel,
  sectionLabels,
  sectionPayload,
  sessionChangeIsHotOnly,
} from '../shared/lib/configSections';
import {
  DRAFT_SAVE_EVENT,
  beginSelfSave,
  discardSections,
  endSelfSave,
  getDraftSnapshot,
  loadDraft,
  markAllSaved,
  markSectionsSaved,
  setDraftModifiedMs,
  setDraftText,
  useDraftSnapshot,
} from './configDraftStore';

/** 需要用户点头才能继续的动作（保存前确认 / 丢弃改动前确认）。 */
export interface DraftConfirm {
  kind: 'ecv-overwrite' | 'reload-discard' | 'save-restart';
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
}

/** 「设备启动着，保存会打断运行」的确认文案。 */
export interface SaveRestartConfirm {
  title: string;
  message: string;
  confirmLabel: string;
}

/**
 * 保存成功但运行中的设备还没按新配置跑。
 *
 * <p>页面上原先只有一句「结构改动在设备重启后生效」，用户得自己回到清单里
 * 找「重启」。这里把"还差什么"和"点哪儿"放在一起：能只应用段就给
 * 「应用到运行中」，只能重载就给「重载这台设备」。</p>
 */
export interface PendingEffect {
  /** 还没生效的段。 */
  sections: readonly ConfigSectionName[];
  /** 能不能只把这些段应用到运行中（结构段不能热应用）。 */
  canApply: boolean;
  /** 一句话说明还差什么。 */
  reason: string;
}

/**
 * 设备配置草稿：读、改、校验、保存、重新载入。
 *
 * <p>草稿本身放在 {@link import('./configDraftStore')} 里、按配置名共享：
 * 切页不再重新读盘，别的页面未保存的改动不会因为切走一次就消失。</p>
 *
 * <p>2026-11-18「按页保存、按段生效」：页面通过 {@code sections} 声明自己拥有
 * 哪几段，保存只提交这些段；本页脏由 {@code dirty} 表达（页签小圆点）。
 * 不传 {@code sections} 时仍是整份保存（「全量配置」页的场景）。</p>
 */
export interface ConfigDraftState {
  configName: string;
  /** 草稿载入状态：idle / loading / ready / missing（文件读不到）。 */
  status: 'idle' | 'loading' | 'ready' | 'missing';
  text: string;
  /** 磁盘基线原文（整份保存页的差异视图用）。 */
  baselineText: string;
  /** 本页拥有并改过的段 */
  dirty: boolean;
  busy: boolean;
  problems: string[];
  notice: string;
  /** 保存成功但设备还没按新配置跑；null = 没有待生效的改动。 */
  pending: PendingEffect | null;
  /** 非空时页面要弹确认框（常量覆盖、丢弃未保存改动） */
  confirm: DraftConfirm | null;
  /** 本页拥有哪些段（提示用；整份保存时为空） */
  sections: readonly ConfigSectionName[];
  setText: (next: string) => void;
  validate: () => Promise<void>;
  save: (options?: { confirmOverwrite?: boolean; confirmed?: boolean }) => Promise<void>;
  reload: () => Promise<void>;
  /** 放弃本页拥有段的未保存改动（回滚到磁盘基线，不影响其它页草稿）。 */
  discardOwned: () => void;
  /** 按新配置重载这台设备：与主机的连接会断，临时固定的数值与计划启用状态会清掉。 */
  reloadDevice: () => Promise<void>;
  /** 只把还没生效的段应用到运行中（主机连接不断）。 */
  applyToRunning: () => Promise<void>;
  /** 确认当前 confirm 并继续 */
  confirmPending: () => Promise<void>;
  cancelPending: () => void;
}

export function useConfigDraft(
  backend: BackendController,
  sessionId: string,
  configNameOverride?: string,
  sections?: readonly ConfigSectionName[],
  confirmOnSave?: SaveRestartConfirm,
): ConfigDraftState {
  /* 显式配置名优先：数据库里还没启动的设备没有会话行，设备页直接给它配置文件名。 */
  const configName = configNameOverride ?? backend.sessions.find((session) => session.id === sessionId)?.config ?? '';
  const snapshot = useDraftSnapshot(configName);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<PendingEffect | null>(null);
  const [confirm, setConfirm] = useState<DraftConfirm | null>(null);
  /* 渲染期同步最新值：异步回调里读到的必须是"现在"打开的那份 */
  const configNameRef = useRef(configName);
  configNameRef.current = configName;
  /** 代次：换配置时 +1。在途请求回来后用它判断"我还是当前这份配置吗"。 */
  const generationRef = useRef(0);
  const backendRef = useRef(backend);
  backendRef.current = backend;
  const sectionsRef = useRef<readonly ConfigSectionName[]>(sections ?? []);
  sectionsRef.current = sections ?? [];
  const ownedSections = sectionsRef.current;
  /** 保存前确认（连接页：设备启动中保存 = 重建会话）。 */
  const confirmOnSaveRef = useRef<SaveRestartConfirm | undefined>(confirmOnSave);
  confirmOnSaveRef.current = confirmOnSave;
  /** 设备是不是启动着——判据是端口开着，不是 GEM 的 ONLINE。 */
  const sessionStarted = (): boolean => backendRef.current.sessions.some(
    (session) => session.id === sessionId && (session.state === 'OPEN' || session.state === 'OPENING'),
  );

  /* 首次挂载 / 换配置时读一次盘；已经有草稿就沿用（切页不再读盘） */
  useEffect(() => {
    if (configName === '') {
      return;
    }
    void loadDraft(configName, () => backendRef.current.readConfig(configName));
  }, [configName]);

  /* 读盘失败的说明搬到页面提示（仓库里只放事实）。
     消息变空（重新载入成功了）时要把之前那条提示撤掉——
     但只撤"这一条"：提示位里还可能有"已重新载入"之类别的内容，
     一起抹掉就丢了。 */
  const appliedMessageRef = useRef('');
  useEffect(() => {
    setNotice((current) => {
      if (snapshot.message !== '') {
        return snapshot.message;
      }
      return current === appliedMessageRef.current ? '' : current;
    });
    appliedMessageRef.current = snapshot.message;
  }, [snapshot.message]);

  /* 换配置时清掉上一份的临时提示。
     busy 也要一起清：保存在途时切走配置，原来那个 finally 只在
     "配置名没变"时才把 busy 放下——配置名变了就永远卡在"保存中"，
     按钮再也点不动。 */
  useEffect(() => {
    /* 代次 +1：在途的保存/校验回来后发现代次变了，就知道自己过期了，
       既不写状态（不能写进新配置的页面），也不去碰 busy。 */
    generationRef.current += 1;
    setProblems([]);
    setNotice('');
    setPending(null);
    setConfirm(null);
    setBusy(false);
  }, [configName]);

  const scope = ownedSections.length > 0 ? ownedSections : CONFIG_SECTION_NAMES;
  const dirtyHere = ownedSections.length > 0
    ? snapshot.parseable && changedSections(snapshot.current, snapshot.baseline, scope).length > 0
    : snapshot.text !== snapshot.baselineText;

  const setText = (next: string) => {
    setDraftText(configName, next);
    setProblems([]);
  };

  const validate = async () => {
    if (configName === '') {
      return;
    }
    const targetName = configName;
    const generation = generationRef.current;
    const text = getDraftSnapshot(targetName).text;
    setBusy(true);
    try {
      const result = await backend.validateConfig(targetName, text);
      if (generationRef.current !== generation || configNameRef.current !== targetName || result === null) {
        return;
      }
      setProblems(result.problems);
      setNotice(result.valid ? '校验通过' : '校验未通过');
    } finally {
      /* 只有还是当前这份配置时才放下 busy：换配置后由换配置那个 effect 负责 */
      if (generationRef.current === generation) {
        setBusy(false);
      }
    }
  };

  /** 保存本页（有 sections 时按段保存，否则整份保存）。 */
  const save = async ({ confirmOverwrite = false, confirmed = false }: { confirmOverwrite?: boolean; confirmed?: boolean } = {}) => {    if (configName === '') {
      return;
    }
    const targetName = configName;
    const generation = generationRef.current;
    const owned = sectionsRef.current;
    /* 先判空改动：干净表单绝不弹重启确认、也不发请求 */
    const snapBefore = getDraftSnapshot(targetName);
    const dirtyNow = owned.length > 0
      ? snapBefore.parseable && changedSections(snapBefore.current, snapBefore.baseline, owned).length > 0
      : snapBefore.text !== snapBefore.baselineText;
    if (!dirtyNow) {
      setNotice('本页没有改动，没有保存');
      return;
    }
    /* 设备启动着 + 这页保存会重建会话：先让操作员确认一次。
       只改超时（T3–T8）或 Trace 容量属于热生效，不断链、无需确认。 */
    const restart = confirmOnSaveRef.current;
    const hotSessionOnly = owned.length === 1
      && owned[0] === 'session'
      && sessionChangeIsHotOnly(snapBefore.current.session, snapBefore.baseline.session);
    if (!confirmed && restart !== undefined && sessionStarted() && !hotSessionOnly) {
      setConfirm({
        kind: 'save-restart',
        title: restart.title,
        message: restart.message,
        confirmLabel: restart.confirmLabel,
        danger: true,
      });
      return;
    }
    /* 用仓库里的最新快照：闭包里的 snapshot 可能落后于最后一次输入提交 */
    const snap = snapBefore;
    setBusy(true);
    beginSelfSave(targetName);
    try {
      if (owned.length === 0) {
        await saveWhole(targetName, snap.text, snap.modifiedMs);
        return;
      }

      const parsed = parseConfigDocument(snap.text);
      if (!parsed.ok) {
        setNotice(`配置原文不是合法 JSON，没有保存：${parsed.error}`);
        return;
      }
      const payload = sectionPayload(owned, parsed.config.root);
      /* 提交快照：请求在途期间用户可能继续输入，成功后只能用这一份推进基线，
         否则那些新输入会被当成已保存（静默丢失） */
      const submitted = snap.current;
      const submittedText = snap.text;
      const result = await backend.saveConfigSections(targetName, payload, snap.modifiedMs, confirmOverwrite);
      if (result === null || generationRef.current !== generation || configNameRef.current !== targetName) {
        return;
      }

      if (result.status === 200) {
        setProblems([]);
        /* 只推进服务端判定为"确实写入了"的那几段，别页的脏保持原样 */
        markSectionsSaved(targetName, result.changed, submitted, submittedText);
        await refreshModifiedMs(targetName);
        setConfirm(null);
        /* 成功不写页面内提示：右下角已经有 toast。下面只在"有东西被重置"时补一句，
           因为那一条必须被看见（周期停了、钉值失效）。 */
        setNotice(await applySavedSections(targetName, result.changed, result.effect));
        return;
      }

      if (result.status === 422) {
        setProblems(result.problems);
        setNotice('保存被拒：配置有问题，文件没有改动');
        return;
      }
      if (result.status === 409) {
        handleGuard(targetName, result.error, result.detail, owned);
        return;
      }
      setNotice(`保存失败（HTTP ${result.status}）${result.detail === '' ? '' : `：${result.detail}`}`);
    } finally {
      endSelfSave(targetName);
      /* 只有还是当前这份配置时才放下 busy：换配置后由换配置那个 effect 负责 */
      if (generationRef.current === generation) {
        setBusy(false);
      }
    }
  };

  /* Ctrl+S（全局广播）：只在有未保存改动时真的保存，避免对干净页面发无意义请求。
     现场从仓库读最新快照算脏：同一拍里输入框刚提交的值也要算进去。 */
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onSaveRequest = () => {
      const snap = getDraftSnapshot(configNameRef.current);
      const owned = sectionsRef.current;
      const dirtyNow = owned.length > 0
        ? snap.parseable && changedSections(snap.current, snap.baseline, owned).length > 0
        : snap.text !== snap.baselineText;
      if (dirtyNow) {
        void saveRef.current();
      }
    };
    window.addEventListener(DRAFT_SAVE_EVENT, onSaveRequest);
    return () => window.removeEventListener(DRAFT_SAVE_EVENT, onSaveRequest);
  }, []);

  /** 整份保存（配置原文页）：沿用原来的 PUT + 自动重载。 */
  const saveWhole = async (targetName: string, text: string, modifiedMs: number | null) => {
    const result = await backend.saveConfig(targetName, text, modifiedMs);
    if (result === null || configNameRef.current !== targetName) {
      return;
    }
    if (result.status === 200) {
      setProblems([]);
      markAllSaved(targetName, text);
      await refreshModifiedMs(targetName);
      /* 目录里的文件大小/修改时间要跟着变，否则概览与清单还挂着旧值 */
      await backendRef.current.refreshConfigs();
      /* 整份保存后 backend.saveConfig 会重载用这份配置的会话：没有待生效的段 */
      setPending(null);
      setNotice('');
    } else if (result.status === 422) {
      setProblems(result.problems);
      setNotice('保存被拒：配置有问题，文件没有改动');
    } else if (result.status === 409) {
      setNotice('保存被拒：配置在编辑期间被其他窗口修改过——请先「重新载入」');
    } else {
      setNotice(`保存失败（HTTP ${result.status}）`);
    }
  };

  /** 保存成功后重新取一次 modifiedMs：下一次 If-Match 才是新的快照。 */
  const refreshModifiedMs = async (targetName: string) => {
    const fresh = await backendRef.current.readConfig(targetName);
    if (fresh !== null) {
      setDraftModifiedMs(targetName, fresh.modifiedMs);
    }
  };

  /** 放弃本页段的未保存改动：只回滚本页拥有的段，别页的草稿保留。 */
  const discardOwned = () => {
    const targetName = configNameRef.current;
    if (targetName === '') {
      return;
    }
    discardSections(targetName, sectionsRef.current);
    setProblems([]);
    setPending(null);
    setNotice('已放弃本页未保存的改动');
  };

  /** 把刚保存的段应用到设备，返回要显示在页面上的提示（'' = 不用写）。 */
  const applySavedSections = async (
    targetName: string,
    changed: readonly ConfigSectionName[],
    effect: ConfigSectionEffect,
  ): Promise<string> => {
    if (changed.length === 0 || sessionId === '') {
      setPending(null);
      return '';
    }
    /* 设备还没启动：文件已经保存，但没有运行实例可应用——启动时按新配置装配 */
    if (!backend.sessions.some((session) => session.id === sessionId)) {
      setPending(null);
      return '已保存：设备未启动，下次启动按新配置生效';
    }
    /* 2026-11-21 用户要求：结构改动不热应用——设备继续跑旧模型，重启设备后才换新结构。
       其余段（throttle 这类 hot 段）照常应用。 */
    const live = changed.filter((section) => section !== 'structure');
    const structureDeferred = live.length !== changed.length;
    if (live.length === 0) {
      setPending({
        sections: changed,
        canApply: false,
        reason: '结构改动要重载这台设备才换新结构',
      });
      return '已保存：结构改动在设备重启后生效';
    }
    setNotice(`已保存（${sectionLabels(live)}），正在应用到设备…`);
    const applied = await backend.applyConfigSections(sessionId, live);
    if (configNameRef.current !== targetName) {
      return '';
    }
    if (applied === null) {
      /* 请求本身没成（后端不可达等）：已提示，但设备还在跑旧配置，就地给重试入口 */
      setPending({ sections: live, canApply: true, reason: '设备还没按新配置跑' });
      return '';
    }
    if (applied.status !== 200) {
      /* 文件已经落盘、但设备没生效：这是最容易被误判成"已上线"的状态，必须留在页面上 */
      setPending({
        sections: live,
        canApply: true,
        reason: `设备未生效：${applied.detail === '' ? applied.error : applied.detail}`,
      });
      return `已保存到文件，但设备未生效（${sectionLabelOf(live)}）`;
    }
    if (structureDeferred) {
      setPending({
        sections: changed.filter((section) => section === 'structure'),
        canApply: false,
        reason: '结构改动要重载这台设备才换新结构',
      });
    } else {
      setPending(null);
    }
    const note = effectNote(applied.effect ?? effect, applied.reset, applied.pinsDropped, applied.plansKept);
    const parts = [note, structureDeferred ? '结构改动在设备重启后生效' : ''].filter((part) => part !== '');
    return parts.join('；');
  };

  /** 按新配置重载这台设备：成功才撤掉「待生效」入口，失败时入口留着。 */
  const reloadDevice = async () => {
    const client = backendRef.current.client;
    if (sessionId === '' || client === null) {
      return;
    }
    setBusy(true);
    try {
      const status = await client.reloadSession(sessionId);
      await backendRef.current.refreshSessions();
      if (status === 200) {
        setPending(null);
        setNotice('已按新配置重载这台设备');
        return;
      }
      setNotice(`重载没有成功（HTTP ${status}）：配置已保存，设备还在跑旧配置`);
    } catch (error) {
      setNotice(`重载失败：${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  /** 只把还没生效的段应用到运行中（主机连接不断）。 */
  const applyToRunning = async () => {
    const current = pending;
    if (current === null || !current.canApply || sessionId === '') {
      return;
    }
    setBusy(true);
    try {
      const applied = await backendRef.current.applyConfigSections(sessionId, current.sections);
      if (applied === null) {
        /* 请求本身没成：入口留着，用户可以再点一次 */
        return;
      }
      if (applied.status === 200) {
        setPending(null);
        setNotice(effectNote(applied.effect, applied.reset, applied.pinsDropped, applied.plansKept));
        return;
      }
      setNotice(`设备未生效：${applied.detail === '' ? applied.error : applied.detail}`);
    } finally {
      setBusy(false);
    }
  };

  /**
   * 保存被守卫拦下：把后端给的原因翻成"该怎么做"。
   *
   * <p>常量覆盖是唯一可以确认后重试的；周期引用冲突必须先停止周期，
   * 所以只提示、不提供"强行保存"。</p>
   */
  const handleGuard = (targetName: string, error: string, detail: string, owned: readonly ConfigSectionName[]) => {
    if (error === 'ecv-overwrite') {
      setConfirm({
        kind: 'ecv-overwrite',
        title: '覆盖主机写入的常量值？',
        message: detail === '' ? '保存会覆盖主机用 S2F15 写入的运行时值。' : detail,
        confirmLabel: '覆盖并保存',
        danger: true,
      });
      return;
    }
    if (error === 'cycle-running-guard') {
      setNotice(`没有保存：${detail === '' ? '有变量/属性正被运行中的周期引用，先停止周期' : detail}`);
      return;
    }
    if (error === 'revision-conflict') {
      setNotice(`保存被拒：${targetName} 在编辑期间被其他窗口修改过——请先「重新载入」`);
      return;
    }
    setNotice(`没有保存：${detail === '' ? error : detail}（本页：${sectionLabels(owned)}）`);
  };

  const reload = async () => {
    if (configName === '') {
      return;
    }
    /* 有未保存改动时先确认：重新载入会用磁盘内容覆盖整份草稿，且没有撤销 */
    const snap = getDraftSnapshot(configName);
    const anyDirty = CONFIG_SECTION_NAMES.some(
      (section) => snap.current[section] !== snap.baseline[section],
    ) || (!snap.parseable && snap.text !== snap.baselineText);
    if (anyDirty) {
      setConfirm({
        kind: 'reload-discard',
        title: '放弃未保存的改动？',
        message: `「重新载入」会用磁盘上的 ${configName} 覆盖整份草稿，所有页面未保存的改动都会丢失。`,
        confirmLabel: '放弃并重新载入',
        danger: true,
      });
      return;
    }
    await loadDraft(configName, () => backend.readConfig(configName), { force: true });
    setNotice(`已重新载入 ${configName}`);
  };

  const confirmPending = async () => {
    const pending = confirm;
    setConfirm(null);
    if (pending === null) {
      return;
    }
    if (pending.kind === 'ecv-overwrite') {
      await save({ confirmOverwrite: true, confirmed: true });
      return;
    }
    if (pending.kind === 'save-restart') {
      await save({ confirmed: true });
      return;
    }
    await loadDraft(configName, () => backend.readConfig(configName), { force: true });
    setNotice(`已重新载入 ${configName}`);
  };

  return {
    configName,
    status: snapshot.status,
    text: snapshot.text,
    baselineText: snapshot.baselineText,
    dirty: dirtyHere,
    busy,
    problems,
    notice,
    pending,
    confirm,
    sections: ownedSections,
    setText,
    validate,
    save,
    reload,
    discardOwned,
    reloadDevice,
    applyToRunning,
    confirmPending,
    cancelPending: () => setConfirm(null),
  };
}

/** 段名列表 → 中文列举（提示里用）。 */
function sectionLabelOf(names: readonly ConfigSectionName[]): string {
  return names.map(sectionLabel).join('、');
}
