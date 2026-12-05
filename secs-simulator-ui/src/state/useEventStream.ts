import { useEffect, useRef } from 'react';
import type { ApiClient, WireMessage } from '../api';

/** 事件流状态。 */
export type StreamState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

/**
 * SSE 类型化通知。
 *
 * <p>与后端 {@code NoticeEvent} 的常量一一对应：{@code s6f11}（采集事件上报）、
 * {@code alarm}（报警置位/清除）、{@code session}（会话状态迁移）、
 * {@code plan-fired}（3.0 M4 编排触发，200ms 合并帧）、{@code device-link}
 * （设备链路相位）、{@code host-link}（主机链路相位）、{@code config-changed}
 * （配置保存/分段保存/新建/删除）。漏订阅等于后端白发。</p>
 *
 * <p>顶层 sessionId 只在会话域事件（s6f11/alarm/session/device-link）帧里出现；
 * plan-fired/host-link/config-changed 的身份在 data 里（deviceId/hostId/name），
 * 帧顶层不带 sessionId，解析后规整成空串。要按设备/主机/配置过滤，读 data。</p>
 */
export type NoticeType =
  | 's6f11'
  | 'alarm'
  | 'session'
  | 'plan-fired'
  | 'device-link'
  | 'host-link'
  | 'config-changed';

export interface NoticeWire {
  type: NoticeType;
  /** 会话域四类才有值；其余类型后端不发顶层 sessionId，这里规整成空串（不是会话 id，别拿它匹配设备/主机/配置）。 */
  sessionId: string;
  at: number;
  data: Record<string, unknown>;
}

/** 事件流回调。 */
export interface EventStreamHandlers {
  /** 新到的报文（暂停时会被暂存，恢复时一次性吐出）。 */
  onFlush: (messages: WireMessage[]) => void;
  /** 状态变化(需要展示连接状态的调用方才用;精简后界面不展示了)。 */
  onState?: (state: StreamState, detail: string) => void;
  /** 需要写进事件流日志的提示（重连、票据失败等）;界面不再展示日志,可选。 */
  onNotice?: (text: string) => void;
  /** 暂停期间因为缓冲写满而丢弃的报文条数（累计值）；可选。 */
  onDropped?: (count: number) => void;
  /**
   * 断线期间的帧补不回来时触发：带断点重连却被服务端告知有缺口（回放窗口已滑过），
   * 或者根本没记住断点。上层可以借此拉一次历史报文兜底。
   *
   * <p>正常重连<b>不再</b>触发它——服务端会用 {@code Last-Event-ID} 增量补发，
   * 每次都全量补拉最近 5000 条既慢又多余。</p>
   */
  onReconnected?: () => void;
  /** 类型化通知（v6:事件/报警/状态迁移）;工作台与设备页的事件流订阅它。 */
  onNoticeEvent?: (notice: NoticeWire) => void;
}

/** 重连间隔（毫秒）。 */
const RECONNECT_MS = 2000;

/** 暂停期间最多暂存的报文条数；超了丢最旧的。 */
const MAX_PAUSED_BUFFER = 5000;

/**
 * 事件流（SSE）连接。
 *
 * <p>单独抽出来是因为这段逻辑有两个坑：
 * 一是<b>票据只能用一次</b>，自动重连必须换一张新票，
 * 带着旧票重连会被 401 打回；二是<b>断线期间的帧</b>——服务端保留了最近一段
 * 帧并支持 {@code Last-Event-ID} 增量回放，重连时带上断点就能补齐；
 * 只有窗口滑过去了才需要全量补拉，那时服务端会发 {@code gap} 帧明说。</p>
 *
 * <p>回调通过 ref 传递：面板每次渲染都会造新函数，
 * 如果直接进依赖数组，连接会被反复拆建。</p>
 *
 * @param client 后端客户端；为 null 表示还没连上后端
 * @param paused 暂停接收：报文照收，但先攒着，恢复时一次性补上
 */
export function useEventStream(
  client: ApiClient | null,
  paused: boolean,
  handlers: EventStreamHandlers,
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const pausedRef = useRef(paused);
  const bufferRef = useRef<WireMessage[]>([]);
  /** 暂停期间被丢掉的报文条数：丢是必要的，但必须让人知道丢了多少。 */
  const droppedRef = useRef(0);
  /** 这一段暂停里是不是已经提示过"有报文被丢弃"（避免每丢一条弹一次）。 */
  const droppedNoticedRef = useRef(false);
  /**
   * 收到的最后一帧序号（SSE 的 {@code id:} 字段）。
   *
   * <p>每次重连都新建 {@code EventSource}，浏览器不会替我们带
   * {@code Last-Event-ID} 头，只能自己记住并在查询参数里带回去。</p>
   */
  const lastEventIdRef = useRef('');

  /* 暂停 → 恢复：把暂存的报文一次性交给上层 */
  useEffect(() => {
    const wasPaused = pausedRef.current;
    pausedRef.current = paused;
    if (wasPaused && !paused) {
      const pending = bufferRef.current;
      bufferRef.current = [];
      if (pending.length > 0) {
        handlersRef.current.onFlush(pending);
      }
      /* 这一段暂停期间丢掉的报文，到恢复时一并报出来 */
      if (droppedRef.current > 0) {
        handlersRef.current.onDropped?.(droppedRef.current);
        droppedRef.current = 0;
      }
      droppedNoticedRef.current = false;
    }
  }, [paused]);

  useEffect(() => {
    if (client === null) {
      handlersRef.current.onState?.('idle', '未连接');
      return;
    }

    let stream: EventSource | null = null;
    let retryTimer = 0;
    let disposed = false;
    let openedOnce = false;
    let lastErrorAt = 0;
    let lastTicketErrorAt = 0;

    const scheduleReconnect = () => {
      if (disposed || retryTimer !== 0) {
        return;
      }
      retryTimer = window.setTimeout(() => {
        retryTimer = 0;
        void connect();
      }, RECONNECT_MS);
    };

    const connect = async () => {
      if (disposed) {
        return;
      }

      try {
        /* 票据是一次性的：每次（重）连都要重新换一张，不能复用 URL */
        const ticket = await client.ticket();
        if (disposed) {
          return;
        }

        /* 带断点重连：服务端据此从回放窗口补发断线期间的帧 */
        const source = new EventSource(client.eventsUrl(ticket, lastEventIdRef.current));
        stream = source;
        handlersRef.current.onState?.(
          openedOnce ? 'reconnecting' : 'connecting',
          openedOnce ? '重连中' : '连接中',
        );

        /** 记下浏览器解析出的帧序号；空串代表这一帧没带 id（心跳、gap）。 */
        const rememberEventId = (event: Event) => {
          const id = (event as MessageEvent).lastEventId;
          if (typeof id === 'string' && id !== '') {
            lastEventIdRef.current = id;
          }
        };

        source.addEventListener('open', () => {
          handlersRef.current.onState?.('connected', '已连接');
          if (openedOnce) {
            /* 有断点就靠服务端增量回放；没断点（断线前一条都没收到）只能拉历史兜底 */
            if (lastEventIdRef.current === '') {
              handlersRef.current.onNotice?.('事件流已重连：没有断点可用，正在补拉历史报文');
              handlersRef.current.onReconnected?.();
            } else {
              handlersRef.current.onNotice?.('事件流已重连：正在补齐断线期间的报文');
            }
          }
          openedOnce = true;
        });

        /* 服务端说回放窗口够不到断点：补不回来的部分只能走历史接口 */
        source.addEventListener('gap', (event) => {
          let lost = 0;
          try {
            const payload = JSON.parse((event as MessageEvent).data) as { lostFrom?: unknown; lostTo?: unknown };
            if (typeof payload.lostFrom === 'number' && typeof payload.lostTo === 'number') {
              lost = Math.max(0, payload.lostTo - payload.lostFrom + 1);
            }
          } catch {
            /* 解析不了就按"有缺口"处理，条数只是提示文案 */
          }
          handlersRef.current.onNotice?.(
            lost > 0
              ? `事件流有 ${lost} 帧已超出回放窗口，正在补拉历史报文`
              : '事件流的回放窗口未覆盖断点，正在补拉历史报文',
          );
          handlersRef.current.onReconnected?.();
        });

        source.addEventListener('heartbeat', (event) => {
          const at = Number(event.data);
          handlersRef.current.onState?.(
            'connected',
            Number.isFinite(at) ? `心跳 ${new Date(at).toLocaleTimeString()}` : '心跳',
          );
        });

        source.addEventListener('message', (event) => {
          rememberEventId(event);
          let parsed: WireMessage;
          try {
            parsed = JSON.parse(event.data) as WireMessage;
          } catch {
            handlersRef.current.onNotice?.('收到无法解析的报文事件');
            return;
          }
          if (pausedRef.current) {
            bufferRef.current.push(parsed);
            /* 暂停可能持续很久（后台标签页/用户忘了恢复）：
               不设上限会把整页内存拖爆，只留最近的 5000 条。
               丢掉的部分要报出来：用户看到的报文列表是缺了一段，
               不说一声就变成了"中间本来就没有报文"。 */
            if (bufferRef.current.length > MAX_PAUSED_BUFFER) {
              const overflow = bufferRef.current.length - MAX_PAUSED_BUFFER;
              bufferRef.current.splice(0, overflow);
              droppedRef.current += overflow;
              handlersRef.current.onDropped?.(droppedRef.current);
              /* 提示只报一次：每丢一条就弹一次提示会把界面刷爆 */
              if (!droppedNoticedRef.current) {
                droppedNoticedRef.current = true;
                handlersRef.current.onNotice?.(
                  `暂停期间报文超过 ${MAX_PAUSED_BUFFER} 条，最早的 ${overflow} 条已被丢弃`,
                );
              }
            }
            return;
          }
          handlersRef.current.onFlush([parsed]);
        });

        /* schema v6 类型化通知:同一条 SSE 通道上的 s6f11/alarm/session 帧；
           3.0 M4 的 plan-fired 是 200ms 合并帧（items 数组），只当刷新信号；
           device-link / host-link 是链路相位，config-changed 是配置变更
           （save/save-section/create/delete）。后端只在会话域四类帧里带顶层
           sessionId，其余类型解构出 undefined，按下游语义规整成空串。 */
        for (const type of [
          's6f11', 'alarm', 'session', 'plan-fired',
          'device-link', 'host-link', 'config-changed',
        ] as const) {
          source.addEventListener(type, (event) => {
            rememberEventId(event);
            let data: Record<string, unknown>;
            try {
              data = JSON.parse((event as MessageEvent).data) as Record<string, unknown>;
            } catch {
              return;
            }
            const { sessionId, at, ...rest } = data;
            handlersRef.current.onNoticeEvent?.({
              type,
              sessionId: typeof sessionId === 'string' ? sessionId : '',
              at: typeof at === 'number' ? at : Date.now(),
              data: rest,
            });
          });
        }

        source.addEventListener('error', () => {
          const state = source.readyState === EventSource.CLOSED ? '已关闭' : '连接中断';
          handlersRef.current.onState?.('reconnecting', `断开（${state}）`);

          const now = Date.now();
          if (now - lastErrorAt > 5000) {
            lastErrorAt = now;
            handlersRef.current.onNotice?.(`事件流断开（${state}），2 秒后用新票据重连`);
          }

          /* 票据只能用一次，自动重连会带着旧票据被 401，必须自己换票重连 */
          source.close();
          if (stream === source) {
            stream = null;
          }
          scheduleReconnect();
        });
      } catch (error) {
        const now = Date.now();
        if (now - lastTicketErrorAt > 10_000) {
          lastTicketErrorAt = now;
          handlersRef.current.onNotice?.(`获取事件流票据失败: ${(error as Error).message}`);
        }
        handlersRef.current.onState?.('reconnecting', '等待重连');
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (retryTimer !== 0) {
        window.clearTimeout(retryTimer);
      }
      stream?.close();
    };
  }, [client]);
}

