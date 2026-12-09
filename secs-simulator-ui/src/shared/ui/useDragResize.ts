import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/**
 * 纵向分隔条的拖拽 + 键盘调整（列宽、侧栏宽度共用）。
 *
 * <p>以前两处各写一遍：侧栏用 pointer 事件 + rAF + aria-valuenow，
 * 表格列宽用 mouse 事件 + 全局监听且完全没有键盘入口。这里收成一套：
 * 指针拖动、双击复位、左右键微调、Home/End 到两端都走同一个 clamp，
 * 读屏拿到的 {@code role="separator"} 属性也一致。</p>
 *
 * <p>{@code onChange} 是拖动中的预览（按帧限流，别在这里写盘），
 * {@code onCommit} 是松手/键盘之后的落盘；不传 onCommit 时预览值就是最终值。</p>
 */
export interface DragResizeOptions {
  /** 当前宽度（px）。 */
  value: number;
  min: number;
  max: number;
  /** 无障碍名字，例如「拖动调整导航宽度」。 */
  label: string;
  /** 拖动中的宽度预览；按帧限流。 */
  onChange: (value: number) => void;
  /** 松手或键盘操作后的落盘。 */
  onCommit?: (value: number) => void;
  /** 双击恢复默认。 */
  onReset?: () => void;
  /** 键盘一步的像素数，默认 16。 */
  step?: number;
  disabled?: boolean;
  /** 拖动期间挂到 body 上的类名（统一光标 / 禁选中）。 */
  bodyClass?: string;
}

/** 直接摊到分隔条元素上的属性；避免调用方漏掉 ARIA 字段。 */
export interface DragResizeProps {
  role: 'separator';
  'aria-orientation': 'vertical';
  'aria-label': string;
  'aria-valuemin': number;
  'aria-valuemax': number;
  'aria-valuenow': number;
  'aria-disabled': true | undefined;
  tabIndex: number;
  title: string;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onDoubleClick: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

export interface DragResizeHandle {
  dragging: boolean;
  props: DragResizeProps;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function useDragResize({
  value, min, max, label, onChange, onCommit, onReset, step = 16, disabled = false, bodyClass,
}: DragResizeOptions): DragResizeHandle {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startValue: number } | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  /* 回调走 ref：调用方每次渲染都换函数身份时不会重启拖拽状态。 */
  const latest = useRef({ value, min, max, onChange, onCommit });
  latest.current = { value, min, max, onChange, onCommit };

  useEffect(() => () => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (bodyClass === undefined) {
      return;
    }
    document.body.classList.toggle(bodyClass, dragging);
    return () => document.body.classList.remove(bodyClass);
  }, [bodyClass, dragging]);

  /** rAF 限流：一次拖动只推一帧的预览，别每像素触发 React 重渲染。 */
  const schedule = useCallback((next: number) => {
    pendingRef.current = next;
    if (frameRef.current !== null) {
      return;
    }
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending !== null) {
        latest.current.onChange(pending);
      }
    });
  }, []);

  const finish = useCallback((event: PointerEvent<HTMLElement>) => {
    if (dragRef.current === null) {
      return;
    }
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending !== null) {
      latest.current.onChange(pending);
    }
    latest.current.onCommit?.(pending ?? latest.current.value);
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (disabled) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = { startX: event.clientX, startValue: latest.current.value };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }, [disabled]);

  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag === null) {
      return;
    }
    const next = clamp(drag.startValue + event.clientX - drag.startX, latest.current.min, latest.current.max);
    schedule(next);
  }, [schedule]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (disabled) {
      return;
    }
    const { min: low, max: high } = latest.current;
    let next: number;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      next = clamp(latest.current.value - step, low, high);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      next = clamp(latest.current.value + step, low, high);
    } else if (event.key === 'Home') {
      next = low;
    } else if (event.key === 'End') {
      next = high;
    } else {
      return;
    }
    event.preventDefault();
    latest.current.onChange(next);
    latest.current.onCommit?.(next);
  }, [disabled, step]);

  const onDoubleClick = useCallback(() => {
    if (!disabled) {
      onReset?.();
    }
  }, [disabled, onReset]);

  return {
    dragging,
    props: {
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': label,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': clamp(value, min, max),
      'aria-disabled': disabled ? true : undefined,
      tabIndex: disabled ? -1 : 0,
      title: disabled ? label : `${label}（双击恢复默认，方向键微调）`,
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onDoubleClick,
      onKeyDown,
    },
  };
}
