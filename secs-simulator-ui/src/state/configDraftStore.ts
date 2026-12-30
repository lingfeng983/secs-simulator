import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { ConfigSectionName } from '../api';
import { PAGE_SECTIONS, emptySectionCanonicals, sectionPayload, sectionsFromText } from '../shared/lib/configSections';
import { parseConfigDocument } from '../features/editors/templateConfig';

/**
 * 配置草稿的共享仓库（2026-11-18 P0）。
 *
 * <p>此前每个配置页各自 {@code useConfigDraft}、各自在挂载时读一次盘：
 * 从「工艺周期」切到「事件计划」再切回来，前者的未保存改动就被重新读盘
 * 悄悄冲掉了——界面上的输入框还可能被 {@code useInputDraftCache} 回填，
 * 看着"还在"，实际早已不在草稿里。</p>
 *
 * <p>现在按<b>配置名</b>只留一份草稿：文本、磁盘基线、每段的规范值都在这里，
 * 页面只是它的视图。切页不再读盘，保存也只需要推进"本页那几段"的基线——
 * 别的页面未保存的改动仍然如实标成脏。</p>
 *
 * <p>按段基线（而不是一份 baselineText）是这次的关键：分段保存只写入了
 * 本页的段，如果直接把整份文本当新基线，其它页未保存的改动会被误标成
 * "已保存"。所以基线按段存，比较也按段做。</p>
 */

type SectionMap = Record<ConfigSectionName, string>;

/** 一份草稿的只读快照（每次变化换新对象，供 useSyncExternalStore 比较）。 */
export interface DraftSnapshot {
  status: 'idle' | 'loading' | 'ready' | 'missing';
  /** 当前草稿原文（含未保存改动） */
  text: string;
  /** 磁盘基线的原文（重新载入就是回到它；也用于解析失败时退回全文比较） */
  baselineText: string;
  modifiedMs: number | null;
  /** 每段的规范 JSON：当前草稿 / 磁盘基线 */
  current: SectionMap;
  baseline: SectionMap;
  /** 原文不是合法 JSON 时按段比较不可用，退回全文比较 */
  parseable: boolean;
  /** 读盘失败的说明（非空时页面要显示） */
  message: string;
}

const EMPTY_SECTIONS = emptySectionCanonicals();

function emptySnapshot(): DraftSnapshot {
  return {
    status: 'idle',
    text: '',
    baselineText: '',
    modifiedMs: null,
    current: EMPTY_SECTIONS,
    baseline: EMPTY_SECTIONS,
    parseable: false,
    message: '',
  };
}

interface Entry {
  snapshot: DraftSnapshot;
  listeners: Set<() => void>;
  loading: Promise<void> | null;
  /** 最近一次被用到的时刻（LRU 淘汰用）。 */
  usedAt: number;
}

/**
 * 草稿仓库最多留多少份。
 *
 * <p>每一份草稿都留着整份原文 + 磁盘基线 + 每段的规范值，体积不小。
 * 开过的配置名都留在模块级 Map 里的话，逛一圈配置目录就能撑爆内存。
 * 超出上限就按"最近最少使用"淘汰（正在被页面订阅的先不动）。</p>
 */
const MAX_DRAFT_ENTRIES = 20;

const entries = new Map<string, Entry>();

/** 共享的空快照：同名请求拿到同一个对象，React 才不会无限重渲染。 */
const EMPTY_SNAPSHOT = emptySnapshot();

/**
 * 草稿的会话级持久化。
 *
 * <p>草稿此前只活在模块级 Map 里：刷新一次、或在桌面壳里换一次后端地址，
 * 改了半天的配置就没了，而界面上连一句"你还有未保存改动"都没有。
 * 存进 sessionStorage 既能跨刷新保住草稿，又不会像 localStorage 那样
 * 在关掉标签后留下"幽灵草稿"。</p>
 *
 * <p>只存<b>正文与 modifiedMs</b>，基线仍然每次从磁盘重读：这样判断"脏"
 * 始终拿真实磁盘内容做基准，服务器上被别人改过也能立刻看出来。</p>
 */
const DRAFT_STORAGE_PREFIX = 'secs.draft.';

/**
 * 「保存当前配置页」的全局广播。
 *
 * <p>保存按钮住在各自的面板里，而快捷键注册在外壳上：外壳发一次事件，
 * 当前挂载的那一页（唯一持有草稿的 useConfigDraft）接住即可。
 * 没有页面在用草稿时事件无人处理，不会产生任何请求。</p>
 */
export const DRAFT_SAVE_EVENT = 'secs:save-draft';

interface StoredDraft {
  text: string;
  modifiedMs: number | null;
}

function storageOf(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    /* 隐私模式 / 被策略禁用：草稿持久化降级为不生效，但不影响编辑本身 */
    return null;
  }
}

function readStored(name: string): StoredDraft | null {
  const storage = storageOf();
  if (storage === null) {
    return null;
  }
  try {
    const raw = storage.getItem(DRAFT_STORAGE_PREFIX + name);
    if (raw === null) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (typeof parsed.text !== 'string') {
      return null;
    }
    return {
      text: parsed.text,
      modifiedMs: typeof parsed.modifiedMs === 'number' ? parsed.modifiedMs : null,
    };
  } catch {
    return null;
  }
}

function writeStored(name: string, text: string, modifiedMs: number | null): void {
  const storage = storageOf();
  if (storage === null) {
    return;
  }
  try {
    storage.setItem(DRAFT_STORAGE_PREFIX + name, JSON.stringify({ text, modifiedMs }));
  } catch {
    /* 配额满（一份配置正文可能很大）：不持久化，但不打断编辑 */
  }
}

function removeStored(name: string): void {
  const storage = storageOf();
  if (storage === null) {
    return;
  }
  try {
    storage.removeItem(DRAFT_STORAGE_PREFIX + name);
  } catch {
    /* 忽略：读不到就当作没有草稿 */
  }
}

/** 快照是否还有未保存改动（解析不了时退回全文比较）。 */
export function isDirtySnapshot(snapshot: DraftSnapshot): boolean {
  if (snapshot.status !== 'ready') {
    return false;
  }
  if (!snapshot.parseable) {
    return snapshot.text !== snapshot.baselineText;
  }
  return (Object.keys(snapshot.current) as ConfigSectionName[])
    .some((section) => snapshot.current[section] !== snapshot.baseline[section]);
}

function entryOf(name: string): Entry {
  let entry = entries.get(name);
  if (entry === undefined) {
    entry = { snapshot: EMPTY_SNAPSHOT, listeners: new Set(), loading: null, usedAt: Date.now() };
    entries.set(name, entry);
    evictOldEntries();
  } else {
    entry.usedAt = Date.now();
  }
  return entry;
}

/**
 * 淘汰用得最少的草稿（没有页面订阅的先走）。
 *
 * <p>正在被页面订阅的条目不能淘汰：那个页面正拿着它的快照，
 * 淘汰掉等于让它读到一份空草稿。</p>
 */
function evictOldEntries(): void {
  if (entries.size <= MAX_DRAFT_ENTRIES) {
    return;
  }
  const candidates = [...entries.entries()]
    .filter(([, entry]) => entry.listeners.size === 0)
    .sort((left, right) => left[1].usedAt - right[1].usedAt);
  for (const [name] of candidates) {
    if (entries.size <= MAX_DRAFT_ENTRIES) {
      return;
    }
    entries.delete(name);
  }
}

/** 丢掉某份草稿（配置被删掉时用：留着也没人再打开它）。 */
export function dropDraft(name: string): void {
  entries.delete(name);
  removeStored(name);
  notifyGlobal();
}

/** 当前仓库里有多少份草稿（测试与排查用）。 */
export function draftEntryCount(): number {
  return entries.size;
}

/* 全局订阅：标签页与侧栏要按配置名列出"哪些还有未保存改动"，
   它们不是某一页的视图，不能只订阅自己那一个条目。 */
const globalListeners = new Set<() => void>();
let globalVersion = 0;

function notifyGlobal(): void {
  globalVersion += 1;
  for (const listener of globalListeners) {
    listener();
  }
}

function commit(name: string, patch: Partial<DraftSnapshot>): void {
  const entry = entryOf(name);
  entry.snapshot = { ...entry.snapshot, ...patch };
  /* 持久化与脏状态同步：脏就存，回到干净就删，避免关标签后留幽灵草稿。
     只在 ready 时动存储——读盘中的 loading 不是"用户已经清空了草稿"，
     真把它删掉，刷新前的改动就在读盘那一瞬间丢了。 */
  if (entry.snapshot.status === 'ready') {
    if (isDirtySnapshot(entry.snapshot)) {
      writeStored(name, entry.snapshot.text, entry.snapshot.modifiedMs);
    } else {
      removeStored(name);
    }
  } else if (entry.snapshot.status === 'missing') {
    /* 配置已经不存在了：留着草稿只会在同名的下一份配置上"诈尸" */
    removeStored(name);
  }
  for (const listener of entry.listeners) {
    listener();
  }
  notifyGlobal();
}

/** 订阅某份配置的草稿变化。 */
export function subscribeDraft(name: string, listener: () => void): () => void {
  const entry = entryOf(name);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

/** 当前快照（同一状态返回同一对象，React 才不会无限重渲染）。 */
export function getDraftSnapshot(name: string): DraftSnapshot {
  if (name === '') {
    return EMPTY_SNAPSHOT;
  }
  const entry = entries.get(name);
  /* 读一个没打开过的配置名不该凭空造一份草稿：仓库会越攒越多 */
  return entry === undefined ? EMPTY_SNAPSHOT : entry.snapshot;
}

/**
 * 从磁盘载入一次草稿。
 *
 * <p>已经载入过就什么都不做——切页不该重新读盘，否则未保存的改动会消失。
 * {@code force} 只给「重新载入 / 保存后取新快照」用。</p>
 *
 * @param name    配置名
 * @param loader  读盘函数（返回 null 表示读不到）
 * @param options force = 强制重读
 */
export async function loadDraft(
  name: string,
  loader: () => Promise<{ text: string; modifiedMs: number | null } | null>,
  options: { force?: boolean } = {},
): Promise<void> {
  const entry = entryOf(name);
  if (options.force !== true && entry.snapshot.status !== 'idle') {
    return entry.loading ?? Promise.resolve();
  }
  const task = (async () => {
    commit(name, { status: 'loading', message: '' });
    try {
      const snapshot = await loader();
      if (snapshot === null) {
        commit(name, {
          status: 'missing',
          text: '',
          baselineText: '',
          modifiedMs: null,
          current: EMPTY_SECTIONS,
          baseline: EMPTY_SECTIONS,
          parseable: false,
          message: `读不到 ${name}，请确认文件是否存在`,
        });
        return;
      }
      const parsed = sectionsFromText(snapshot.text);
      /* 上次会话留下的草稿：正文用草稿，基线仍用刚读到的磁盘内容。
         刷新后"我有未保存改动"这件事必须还在，否则用户会以为改丢了 */
      const stored = options.force === true ? null : readStored(name);
      const restored = stored !== null && stored.text !== snapshot.text
        ? sectionsFromText(stored.text)
        : null;
      const draftText = restored === null || stored === null ? snapshot.text : stored.text;
      commit(name, {
        status: 'ready',
        text: draftText,
        baselineText: snapshot.text,
        modifiedMs: snapshot.modifiedMs,
        current: restored === null ? parsed.canonicals : restored.canonicals,
        baseline: parsed.canonicals,
        parseable: restored === null ? parsed.ok : restored.ok,
        message: '',
      });
    } finally {
      entry.loading = null;
    }
  })();
  entry.loading = task;
  return task;
}

/** 编辑草稿正文（每次都重算各段规范值，比较是纯字符串相等）。 */
export function setDraftText(name: string, text: string): void {
  const parsed = sectionsFromText(text);
  commit(name, { text, current: parsed.canonicals, parseable: parsed.ok });
}

/**
 * 某些段保存成功：只把这几段的基线推进到<b>实际提交的那份内容</b>。
 *
 * <p>其它段保持原基线，所以「别的页面还有未保存改动」这件事不会被
 * 一次本页保存抹掉。</p>
 *
 * <p>关键点：基线必须取发请求那一刻的快照 {@code submitted}，不能读
 * {@code snapshot.current}。保存请求在途时用户继续输入的内容不在这次请求里，
 * 若拿当前值当基线，这些输入会被误判成「已保存」——页签的未保存标记消失，
 * 下次保存回「本页没有改动」，输入就这么静默丢了。</p>
 *
 * @param name          配置名
 * @param sections      服务端确认写入的段
 * @param submitted     发起请求时的段快照
 * @param submittedText 发起请求时的配置原文
 */
export function markSectionsSaved(
  name: string,
  sections: readonly ConfigSectionName[],
  submitted: SectionMap,
  submittedText: string,
): void {
  const entry = entryOf(name);
  const baseline: SectionMap = { ...entry.snapshot.baseline };
  for (const section of sections) {
    baseline[section] = submitted[section];
  }
  commit(name, { baseline, baselineText: submittedText });
}

/**
 * 整份保存成功（配置原文页）：所有段一起推进到实际提交的原文。
 *
 * @param name          配置名
 * @param submittedText 发起请求时的配置原文
 */
export function markAllSaved(name: string, submittedText: string): void {
  const entry = entryOf(name);
  commit(name, {
    baseline: sectionsFromText(submittedText).canonicals,
    baselineText: submittedText,
  });
}

/** 保存后拿到新的 modifiedMs（下一次 If-Match 用它）；给了 baselineText 一并刷新磁盘基线原文。 */
export function setDraftModifiedMs(name: string, modifiedMs: number | null, baselineText?: string): void {
  commit(name, baselineText === undefined ? { modifiedMs } : { modifiedMs, baselineText });
}

/**
 * 放弃指定段的本页未保存改动：把这些段恢复为磁盘基线里的值，其它段的草稿保留。
 */
export function discardSections(name: string, sections: readonly ConfigSectionName[]): void {
  const entry = entries.get(name);
  if (entry === undefined || entry.snapshot.status !== 'ready') {
    return;
  }
  const current = parseConfigDocument(entry.snapshot.text);
  const baseline = parseConfigDocument(entry.snapshot.baselineText);
  if (!current.ok || !baseline.ok) {
    /* 原文坏了时没法按段精准回滚，退回整份磁盘原文 */
    setDraftText(name, entry.snapshot.baselineText);
    return;
  }
  const patch = sectionPayload(sections, baseline.config.root);
  for (const [section, value] of Object.entries(patch)) {
    applySectionValue(current.config.root, section as ConfigSectionName, value);
  }
  setDraftText(name, JSON.stringify(current.config.root, null, 2));
}

/** 把一段的提交载荷写回配置根对象（discardSections 用）。 */
function applySectionValue(root: Record<string, unknown>, section: ConfigSectionName, value: unknown): void {
  if (section === 'session') {
    root.session = value;
    return;
  }
  if (section === 'cycle') {
    root.cycle = value;
    return;
  }
  if (section === 'constants' || section === 'context') {
    root[section === 'context' ? 'context' : 'equipment'] = section === 'context'
      ? value
      : { ...((root.equipment ?? {}) as Record<string, unknown>), constants: value };
    return;
  }
  if (section === 'plans' || section === 'throttle') {
    const events = { ...((root.events ?? {}) as Record<string, unknown>) };
    if (section === 'plans') {
      events.plans = value;
    } else if (value !== null && typeof value === 'object') {
      Object.assign(events, value);
    }
    root.events = events;
    return;
  }
  const equipment = { ...((root.equipment ?? {}) as Record<string, unknown>) };
  const currentUnits = Array.isArray(equipment.units) ? equipment.units as Array<Record<string, unknown>> : [];
  if (section === 'structure') {
    const incoming = (value ?? {}) as Record<string, unknown>;
    const incomingUnits = Array.isArray(incoming.units) ? incoming.units as Array<Record<string, unknown>> : [];
    /* 结构只拥有 unitId/name/injectUnitId：回滚时保留当前单元里的 svids/reports 等其它页草稿 */
    const merged = incomingUnits.map((baseUnit) => {
      const existing = currentUnits.find((unit) => unit.unitId === baseUnit.unitId);
      return { ...(existing ?? {}), ...baseUnit };
    });
    equipment.name = incoming.name;
    equipment.idSpace = incoming.idSpace;
    equipment.units = merged;
    root.equipment = equipment;
    return;
  }
  /* svids / reports / ceids：把各单元对应字段恢复为基线值，其它字段不动 */
  if (value !== null && typeof value === 'object') {
    const payload = value as Record<string, unknown>;
    const field = section === 'svids' ? 'svids' : section === 'reports' ? 'reports' : section === 'ceids' ? 'ceids' : null;
    const payloadUnits = Array.isArray(payload.units) ? payload.units as Array<Record<string, unknown>> : [];
    if (field !== null) {
      equipment.units = currentUnits.map((unit) => {
        const fromBase = payloadUnits.find((item) => item.unitId === unit.unitId);
        return fromBase === undefined ? unit : { ...unit, [field]: fromBase[field] };
      });
    }
    if ('globalSvids' in payload) equipment.globalSvids = payload.globalSvids;
    if ('globalCeids' in payload) equipment.globalCeids = payload.globalCeids;
    root.equipment = equipment;
  }
}

/* ---------- 本端自写保护：保存请求与随后 SSE 回声之间别让外部更新误判 ---------- */
const selfSaveCounts = new Map<string, number>();
const selfSaveWaiters = new Map<string, Array<() => void>>();

/** 标记一次本端配置写入开始。 */
export function beginSelfSave(name: string): void {
  selfSaveCounts.set(name, (selfSaveCounts.get(name) ?? 0) + 1);
}

/** 标记一次本端配置写入结束（含其生效动作）；结束时唤醒等待者。 */
export function endSelfSave(name: string): void {
  const next = (selfSaveCounts.get(name) ?? 1) - 1;
  if (next > 0) {
    selfSaveCounts.set(name, next);
    return;
  }
  selfSaveCounts.delete(name);
  const waiters = selfSaveWaiters.get(name) ?? [];
  selfSaveWaiters.delete(name);
  for (const resolve of waiters) {
    resolve();
  }
}

/** 等待当前在途的本端自写完成；没有在途写入立即返回。 */
export function waitForSelfSave(name: string): Promise<void> {
  if ((selfSaveCounts.get(name) ?? 0) === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const list = selfSaveWaiters.get(name) ?? [];
    list.push(resolve);
    selfSaveWaiters.set(name, list);
  });
}

/** 订阅一份草稿（页面用）。 */
export function useDraftSnapshot(name: string): DraftSnapshot {
  const subscribe = useCallback((listener: () => void) => subscribeDraft(name, listener), [name]);
  const read = useCallback(() => getDraftSnapshot(name), [name]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * 配置区各页签里哪些还有未保存改动（页签上点小圆点）。
 *
 * <p>一台设备可能同时改着好几页：只给"当前页有未保存改动"的提示不够——
 * 切走后那几页看不出还脏着。这里按页面声明的段算一遍，页签直接标出来。</p>
 */
export function useDirtyPages(configName: string): ReadonlySet<string> {
  const snapshot = useDraftSnapshot(configName);
  return useMemo(() => {
    const dirty = new Set<string>();
    if (configName === '' || snapshot.status !== 'ready') {
      return dirty;
    }
    for (const [page, sections] of Object.entries(PAGE_SECTIONS)) {
      if (sections.some((section) => snapshot.current[section] !== snapshot.baseline[section])) {
        dirty.add(page);
      }
    }
    return dirty;
  }, [configName, snapshot]);
}

function subscribeAnyDraft(listener: () => void): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

/** 当前所有还有未保存改动的配置名（标签页、侧栏、清单要标出来）。 */
export function dirtyDraftNames(): ReadonlySet<string> {
  const names = new Set<string>();
  for (const [name, entry] of entries) {
    if (isDirtySnapshot(entry.snapshot)) {
      names.add(name);
    }
  }
  return names;
}

/**
 * 订阅「哪些配置还有未保存改动」。
 *
 * <p>用版本号做快照：commit 时 +1，React 只在真有变化时重渲染；
 * 直接把 Set 当快照会在每次渲染都算出一个新对象，触发无限重渲染。</p>
 */
export function useDirtyDraftNames(): ReadonlySet<string> {
  const version = useSyncExternalStore(subscribeAnyDraft, () => globalVersion, () => globalVersion);
  return useMemo(() => dirtyDraftNames(), [version]);
}

