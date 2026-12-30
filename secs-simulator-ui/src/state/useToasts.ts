import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** 提示的种类。 */
export type ToastKind = 'success' | 'error' | 'info' | 'warn';

/** 一条提示。 */
export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  /** 补充说明，比如错误详情。 */
  detail?: string;
  at: number;
}

/** 提示的默认停留时间（毫秒）。错误停久一点，用户要读。 */
const TIMEOUT: Record<ToastKind, number> = {
  success: 2600,
  info: 3200,
  warn: 5000,
  error: 8000,
};

/** 同时最多显示几条；再多就顶掉最旧的。 */
const MAX_VISIBLE = 3;

/** 通知接口：面板只管喊一声，呈现细节由宿主统一管。 */
export interface Notifier {
  toasts: Toast[];
  /** 弹一条提示。 */
  notify: (kind: ToastKind, title: string, detail?: string) => void;
  success: (title: string, detail?: string) => void;
  error: (title: string, detail?: string) => void;
  info: (title: string, detail?: string) => void;
  warn: (title: string, detail?: string) => void;
  /** 关掉一条。 */
  dismiss: (id: number) => void;
  /** 全部关掉。 */
  dismissAll: () => void;
}

/**
 * 轻量通知中心。
 *
 * <p>存在的原因很实际：以前所有操作结果都写进页面最底部的日志，
 * 用户点了"上报"之后，什么反馈都没有——要么滚到最底下才看得到，
 * 要么干脆不知道成没成。提示条把反馈送到眼睛所在的位置。</p>
 */
export function useToasts(): Notifier {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());
  const idsByKey = useRef(new Map<string, number>());

  const dismiss = useCallback((id: number) => {
    setToasts((previous) => {
      const target = previous.find((toast) => toast.id === id);
      if (target !== undefined && idsByKey.current.get(`${target.kind}|${target.title}`) === id) {
        idsByKey.current.delete(`${target.kind}|${target.title}`);
      }
      return previous.filter((toast) => toast.id !== id);
    });
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const notify = useCallback(
    (kind: ToastKind, title: string, detail?: string) => {
      const key = `${kind}|${title}`;
      /* 同类型同标题的重复提示合并：刷新计时与补充说明，不再叠出一排「已保存」 */
      const existingId = idsByKey.current.get(key);
      const id = existingId ?? nextId.current;
      if (existingId === undefined) {
        nextId.current += 1;
        idsByKey.current.set(key, id);
      }
      const oldTimer = timers.current.get(id);
      if (oldTimer !== undefined) {
        window.clearTimeout(oldTimer);
      }
      setToasts((previous) => {
        const filtered = existingId === undefined ? previous : previous.filter((toast) => toast.id !== existingId);
        const next = [...filtered, { id, kind, title, detail, at: Date.now() }];
        return next.length > MAX_VISIBLE ? next.slice(next.length - MAX_VISIBLE) : next;
      });
      const timer = window.setTimeout(() => dismiss(id), TIMEOUT[kind]);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  const dismissAll = useCallback(() => {
    setToasts([]);
    for (const timer of timers.current.values()) {
      window.clearTimeout(timer);
    }
    timers.current.clear();
    idsByKey.current.clear();
  }, []);

  /* 组件卸载时把定时器清干净：留着会对着已卸载的组件 setState */
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) {
        window.clearTimeout(timer);
      }
      pending.clear();
    };
  }, []);

  /* 最新列表的镜像：下面的通知对象靠它给出 toasts，自己不再随列表变化。 */
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;

  /**
   * <p><b>这个对象必须保持引用稳定</b>，只有 toasts 通过 getter 取最新值。</p>
   *
   * <p>以前它是 `useMemo(..., [toasts, ...])`：每弹一条提示就换一个新对象。
   * 而调用方普遍把 notifier 写进 effect 的依赖数组（如模板清单的加载
   * `useEffect(..., [client, notifier])`），于是"请求失败 → 弹错误提示 →
   * notifier 换引用 → effect 重跑 → 再请求"成了一个自激循环：后端没启动时
   * 一秒内能打出上百条代理错误，终端直接刷屏。提示列表本身通过 App 的
   * 重渲染照常更新，不需要靠换引用来通知。</p>
   */
  return useMemo<Notifier>(
    () => ({
      get toasts() {
        return toastsRef.current;
      },
      notify,
      success: (title, detail) => notify('success', title, detail),
      error: (title, detail) => notify('error', title, detail),
      info: (title, detail) => notify('info', title, detail),
      warn: (title, detail) => notify('warn', title, detail),
      dismiss,
      dismissAll,
    }),
    [notify, dismiss, dismissAll],
  );
}
