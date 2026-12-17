import { useCallback, useEffect, useState } from 'react';
import { createClient } from '../api';
import type { CollectPlan, TracePlan } from '../api';
import { usePersistentState } from './usePersistentState';

/**
 * 主机域的「配置区 → 运行区」共享草稿与已保存方案。
 *
 * <p>表单草稿、勾选等界面状态按 hostId 分桶落在 localStorage；**方案库**
 * （Trace / S1F3 采集配置）落 config.db（/api/v2/hosts/{id}/plans）——
 * 配置区的「保存为方案」是配置数据，换机器、重启后端都不丢。</p>
 */

/* 方案的类型定义放在 api 层（接口与界面共用一份）：这里再导出一次，
   免得别的模块为了引一个类型而绕到 api 层去。 */
export type { CollectPlan, TracePlan };

/** Trace 表单草稿（配置区与运行区共用）。 */
export interface TraceDraft {
  trid: string;
  dsper: string;
  totsmp: string;
  repgsz: string;
  svids: string;
}

/** S1F3 采集表单草稿（配置区与运行区共用）。 */
export interface CollectDraft {
  startCeid: string;
  stopCeid: string;
  intervalMs: string;
  svids: string;
}

export const DEFAULT_TRACE_DRAFT: TraceDraft = {
  trid: '1', dsper: '1000', totsmp: '100', repgsz: '1', svids: '1001, 1003',
};

export const DEFAULT_COLLECT_DRAFT: CollectDraft = {
  startCeid: '2001', stopCeid: '2002', intervalMs: '1000', svids: '1001, 1003',
};

function hostKey(hostId: string, kind: string): string {
  return `secs.host.${hostId}.${kind}`;
}

/** 跨标签页也安全的轻量 id（不依赖 crypto.randomUUID 的可用性）。 */
export function planId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj !== undefined && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useTracePlans(hostId: string) {
  return useHostPlansDb<TracePlan>(hostId, 'trace');
}

export function useCollectPlans(hostId: string) {
  return useHostPlansDb<CollectPlan>(hostId, 'collect');
}

/** 方案库的状态位：首轮读盘状态 + 保存失败原因。 */
export interface PlanLibraryMeta {
  /** 首轮载入是否已结束（首轮之后恒为 true）。 */
  loaded: boolean;
  /** 首轮读盘失败的原因；成功为空串。 */
  error: string;
  /** 上一次落库失败的原因；成功后清空。 */
  saveError: string;
}

/**
 * 方案库（配置区）：落 config.db（/api/v2/hosts/{id}/plans）。
 *
 * <p>载入按 hostId 拉一次；setPlans 仍保持旧签名（updater），内部对前后
 * 两个列表做差量同步——新增与内容变更的 POST、删除的 DELETE。</p>
 *
 * <p>落库失败不再只记控制台：失败的那几条<b>退回改动前的样子</b>（其余成功的保留），
 * 原因写进 {@code saveError} 由方案表上方的行内提示展示。以前是乐观更新之后
 * 静默吞掉错误，用户以为存上了，刷新才发现没存。</p>
 *
 * <p>第三个返回值是状态位：{@code loaded} 只在首轮为 false（之后恒为 true），
 * {@code error} 是首轮读盘失败的原因——方案表靠它们区分"还在读""读不到""真的没有"。</p>
 */
function useHostPlansDb<T extends TracePlan | CollectPlan>(
  hostId: string,
  kind: 'trace' | 'collect',
): [T[], (updater: (previous: T[]) => T[]) => void, PlanLibraryMeta] {
  const [plans, setPlansLocal] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  useEffect(() => {
    if (hostId === '') {
      setPlansLocal([]);
      setLoaded(true);
      setError('');
      setSaveError('');
      return;
    }
    let cancelled = false;
    setLoaded(false);
    setError('');
    setSaveError('');
    void createClient().listHostPlansV2<T>(hostId, kind)
      .then((list) => {
        if (!cancelled) {
          setPlansLocal(list);
          setError('');
          setLoaded(true);
        }
      })
      .catch((cause) => {
        /* 以前是空 catch：后端不可达时方案表显示"还没有方案"，用户以为方案丢了。
           记下原因，表格走「读取失败 + 重试」分支。 */
        if (!cancelled) {
          setError((cause as Error)?.message ?? '读取方案库失败');
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [hostId, kind]);
  const setPlans = useCallback((updater: (previous: T[]) => T[]) => {
    setPlansLocal((previous) => {
      const next = updater(previous);
      void syncHostPlans(hostId, kind, previous, next).then((failures) => {
        if (failures.length === 0) {
          setSaveError('');
          return;
        }
        /* 落库失败：把失败的那几条退回改动前，成功的保留（整表回滚会连累
           同时改好的其他方案）。退回之后再提示，用户看到的就是后端的真实状态。 */
        setPlansLocal((current) => revertFailed(current, previous, failures));
        setSaveError(describeFailures(failures));
      });
      return next;
    });
  }, [hostId, kind]);
  return [plans, setPlans, { loaded, error, saveError }];
}

/**
 * 方案内容的稳定序列化：按 key 排序后再 stringify。
 *
 * <p>键顺序不影响语义，但会影响 {@code JSON.stringify} 的结果；编辑分支虽然写的是
 * {@code { ...plan, ...body }}（键顺序天然稳定），这里仍显式排序，
 * 免得以后有人改成 {@code Object.assign} 或换写法时把"没改过的方案"误判成"改过"。</p>
 */
function stablePlanKey(plan: unknown): string {
  if (plan === null || typeof plan !== 'object') {
    return JSON.stringify(plan);
  }
  if (Array.isArray(plan)) {
    return `[${plan.map(stablePlanKey).join(',')}]`;
  }
  const record = plan as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stablePlanKey(record[key])}`).join(',')}}`;
}

/** 一条落库失败的记录：失败的是哪条、哪个动作。 */
export interface PlanSyncFailure<T> {
  op: 'save' | 'delete';
  plan: T;
}

/** 对前后两个列表做差量同步：新增与内容变更 POST、删除 DELETE。返回失败清单。 */
async function syncHostPlans<T extends TracePlan | CollectPlan>(
  hostId: string,
  kind: 'trace' | 'collect',
  previous: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): Promise<Array<PlanSyncFailure<T>>> {
  if (hostId === '') {
    return [];
  }
  const client = createClient();
  const failures: Array<PlanSyncFailure<T>> = [];
  const previousById = new Map(previous.map((plan) => [plan.id, plan]));
  const nextIds = new Set(next.map((plan) => plan.id));
  /* 先 POST（新增 + 内容变更），再 DELETE 移除：顺序不能反，
     否则"改名同时删掉另一条"时后端会先把 id 复用关系搅乱。 */
  for (const plan of next) {
    const before = previousById.get(plan.id);
    /* 新增（before 不存在）或内容变了（before 存在但序列化不同）才落库：
       编辑保持 id 不变，旧的实现既不 POST 也不 DELETE，改动刷新就丢。 */
    if (before === undefined || stablePlanKey(before) !== stablePlanKey(plan)) {
      try {
        await client.saveHostPlanV2(hostId, kind, plan);
      } catch (error) {
        console.error('保存主机方案失败', error);
        failures.push({ op: 'save', plan });
      }
    }
  }
  for (const plan of previous) {
    if (!nextIds.has(plan.id)) {
      try {
        await client.deleteHostPlanV2(hostId, kind, plan.id);
      } catch (error) {
        console.error('删除主机方案失败', error);
        failures.push({ op: 'delete', plan });
      }
    }
  }
  return failures;
}

/**
 * 把落库失败的那几条退回改动前的样子，成功的保留。
 *
 * <p>逐条回滚而不是整表回滚：一次操作可能同时改了几条，其中一条失败不该把
 * 已经存进去的其他改动一起抹掉。顺序沿用改动前的位置（失败的是新增就移除，
 * 失败的是删除就按原位插回）。</p>
 */
function revertFailed<T extends TracePlan | CollectPlan>(
  current: ReadonlyArray<T>,
  previous: ReadonlyArray<T>,
  failures: ReadonlyArray<PlanSyncFailure<T>>,
): T[] {
  const previousById = new Map(previous.map((plan) => [plan.id, plan]));
  const byId = new Map(current.map((plan) => [plan.id, plan]));
  for (const failure of failures) {
    if (failure.op === 'save') {
      const before = previousById.get(failure.plan.id);
      if (before === undefined) {
        byId.delete(failure.plan.id);
      } else {
        byId.set(failure.plan.id, before);
      }
    } else {
      byId.set(failure.plan.id, failure.plan);
    }
  }
  /* 先按改动前的顺序排（未动的条目位置不变），再把纯新增的接在后面 */
  const ordered: T[] = [];
  for (const plan of previous) {
    const kept = byId.get(plan.id);
    if (kept !== undefined) {
      ordered.push(kept);
      byId.delete(plan.id);
    }
  }
  for (const plan of current) {
    const kept = byId.get(plan.id);
    if (kept !== undefined) {
      ordered.push(kept);
      byId.delete(plan.id);
    }
  }
  return ordered;
}

/** 失败提示文案：说清失败了几条、界面已经退回什么状态、下一步做什么。 */
function describeFailures<T>(failures: ReadonlyArray<PlanSyncFailure<T>>): string {
  const saves = failures.filter((failure) => failure.op === 'save').length;
  const deletes = failures.length - saves;
  const parts: string[] = [];
  if (saves > 0) {
    parts.push(`${saves} 条新增/改动`);
  }
  if (deletes > 0) {
    parts.push(`${deletes} 条删除`);
  }
  return `方案没能存到后端：${parts.join('、')}失败，这几条已经退回改动前的样子。`
    + '后端恢复后重新操作一次即可。';
}

export function useTraceDraft(hostId: string) {
  return usePersistentState<TraceDraft>(hostKey(hostId, 'trace-draft'), DEFAULT_TRACE_DRAFT);
}

export function useCollectDraft(hostId: string) {
  return usePersistentState<CollectDraft>(hostKey(hostId, 'collect-draft'), DEFAULT_COLLECT_DRAFT);
}

/**
 * 主机「消息发送 / 手动操作」的 SML 草稿：报文模板页可以一键填入。
 *
 * <p>默认值是 {@code null}（没存过）而不是空串：用户清空编辑框也要能存成
 * 空串，不能被当成"没存过"再回退成默认报文。</p>
 */
export function useHostSendDraft(hostId: string, kind: 'send' | 'manual' = 'send') {
  return usePersistentState<string | null>(hostKey(hostId, `${kind}-draft`), null);
}

/** S1F3 采集曲线里勾选要看的 SVID；空数组 = 按默认全选处理。 */
export function useCollectSelection(hostId: string) {
  return usePersistentState<number[]>(hostKey(hostId, 'collect-selection'), []);
}

/**
 * Trace 曲线里每个 TRID 单独记一组要看的 SVID：
 * 不同 Trace 采集计划可以分别调整，不互相覆盖。
 */
export function useTraceSelection(hostId: string) {
  return usePersistentState<Record<string, number[]>>(hostKey(hostId, 'trace-selection'), {});
}

/** 把「1, 2;3」这类输入解析成去重后的正整数列表。 */
export function parseIdList(text: string): number[] {
  const result: number[] = [];
  for (const piece of text.split(/[\s,;]+/)) {
    if (piece === '') {
      continue;
    }
    const value = Number(piece);
    if (Number.isInteger(value) && value >= 1 && !result.includes(value)) {
      result.push(value);
    }
  }
  return result;
}
