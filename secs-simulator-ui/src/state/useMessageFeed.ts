import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiClient,
  MessageHistoryPageQuery,
  MessagePage,
  WireMessage,
} from '../api';
import type { MonitorTarget } from '../features/panels/MessageMonitorDrawer';
import { mergeMessages } from '../shared/lib/messageFilter';

/** 界面保留的报文条数（消息监视面板用；与后端内存上限 5000 不同，界面只留最近的）。 */
export const MAX_LIVE_MESSAGES = 5_000;

/**
 * 消息监控的数据源（从 App.tsx 拆出）。
 *
 * <p>实时报文缓冲、SSE 合批入队、启动补拉与按对象回读磁盘历史都收在这里；
 * 界面只消费 {@code messages} 与两个动作。</p>
 */
export function useMessageFeed(client: ApiClient) {
  /** 实时报文缓冲：SSE 增量 + 历史补拉，消息监视面板消费。 */
  const [liveMessages, setLiveMessages] = useState<WireMessage[]>([]);
  /** SSE 报文先攒 150 ms 再合并：高峰期逐条 setState 会让整页每秒重渲染几十次。 */
  const pendingMessages = useRef<WireMessage[]>([]);
  const messageFlushTimer = useRef<number | null>(null);

  /** 补拉最近报文历史：页面刷新/SSE 重连后，消息监视面板不至于从空白开始。 */
  const reloadMessageHistory = useCallback(() => {
    void client
      .messages('', '', 5_000)
      .then((page) => {
        setLiveMessages((previous) => mergeMessages(previous, page.messages, MAX_LIVE_MESSAGES));
      })
      .catch(() => {
        /* 后端不支持/不可达时保持现有缓冲，下一轮 SSE 会继续补 */
      });
  }, [client]);

  useEffect(() => {
    reloadMessageHistory();
  }, [reloadMessageHistory]);

  /**
   * 消息监控「加载更早日志」：按当前选中的设备/主机回读磁盘对象日志。
   *
   * <p>设备走 {@code session=<设备>}（logs/devices 设备视角文件），主机走
   * {@code host=<实例>}（logs/hosts 主机视角文件）；收/发方向在两侧语义相反，
   * 由监控抽屉按视角换算好再传进来。</p>
   */
  const loadMessageHistory = useCallback(
    (target: MonitorTarget, query: MessageHistoryPageQuery): Promise<MessagePage> => {
      const isHost = target.kind === 'host';
      return client.messages(isHost ? '' : target.id, query.direction ?? '', query.limit ?? 200, {
        host: isHost ? target.id : '',
        perspective: isHost ? 'host' : 'device',
        history: true,
        before: query.before,
        beforeSeq: query.beforeSeq,
        stream: query.stream,
        function: query.function,
      });
    },
    [client],
  );

  /** SSE 报文批量入缓冲：150 ms 合并一次，避免高吞吐时整页跟着每条报文重渲染。 */
  const enqueueMessages = useCallback((batch: WireMessage[]) => {
    pendingMessages.current.push(...batch);
    /* 极端情况下（后台标签页）也不让待合并队列无限长 */
    if (pendingMessages.current.length > 4000) {
      pendingMessages.current = pendingMessages.current.slice(-4000);
    }
    if (messageFlushTimer.current !== null) {
      return;
    }
    messageFlushTimer.current = window.setTimeout(() => {
      messageFlushTimer.current = null;
      const pending = pendingMessages.current;
      pendingMessages.current = [];
      setLiveMessages((previous) => mergeMessages(previous, pending, MAX_LIVE_MESSAGES));
    }, 150);
  }, []);

  useEffect(() => () => {
    if (messageFlushTimer.current !== null) {
      window.clearTimeout(messageFlushTimer.current);
      messageFlushTimer.current = null;
    }
  }, []);

  return { liveMessages, reloadMessageHistory, loadMessageHistory, enqueueMessages };
}
