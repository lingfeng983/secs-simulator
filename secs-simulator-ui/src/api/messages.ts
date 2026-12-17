/**
 * 观测域端点：SSE 票据、报文历史、审计、日志级别。
 *
 * <p>都是"看"的接口，不改变设备状态；写入类端点在各会话/配置域里。</p>
 */

import type { ApiClient, AuditEntryView, AuditFilters, MessageHistoryOptions, MessagePage } from './types';
import { apiUrl, readJson, request, requireText } from './base';

type MessageApi = Pick<
  ApiClient,
  | 'ticket'
  | 'eventsUrl'
  | 'messages'
  | 'audit'
  | 'logLevel'
  | 'setLogLevel'
>;

export const messageApi: MessageApi = {
  async ticket() {
    const body = await readJson<Record<string, unknown>>(
      await request(apiUrl('/api/v1/ticket'), { method: 'POST' }),
    );
    /* 票据缺了就是协议不对：以前返回 undefined，界面拿它拼出
       "?ticket=undefined" 的 SSE 地址，然后一直重连到底。 */
    return requireText(body.ticket, 'SSE 票据');
  },
  eventsUrl(ticket, lastEventId) {
    const query = new URLSearchParams({ ticket });
    /* 重连时把上次收到的帧序号带回去：服务端从回放窗口里补发断线期间的帧，
       界面就不必每次都拉一遍最近 5000 条历史。 */
    if (lastEventId !== undefined && lastEventId !== '') {
      query.set('lastEventId', lastEventId);
    }
    return apiUrl(`/api/v1/events?${query}`);
  },
  async messages(sessionId, direction, limit, opts) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (sessionId !== '') {
      query.set('session', sessionId);
    }
    if (direction !== '') {
      query.set('direction', direction);
    }
    if (opts?.before !== undefined && opts.before > 0) {
      query.set('before', String(opts.before));
    }
    if (opts?.beforeSeq !== undefined && opts.beforeSeq > 0) {
      query.set('beforeSeq', String(opts.beforeSeq));
    }
    if (opts?.stream !== undefined) {
      query.set('stream', String(opts.stream));
    }
    if (opts?.function !== undefined) {
      query.set('function', String(opts.function));
    }
    if (opts?.host !== undefined && opts.host !== '') {
      query.set('host', opts.host);
    }
    if (opts?.perspective !== undefined) {
      query.set('perspective', opts.perspective);
    }
    if (opts?.history === true) {
      query.set('history', '1');
    }
    const body = await readJson<Partial<MessagePage>>(
      await request(apiUrl(`/api/v1/messages?${query}`)),
    );
    /* 缺字段时按"没有历史"兜底，而不是把 undefined 摊到界面上 */
    return {
      messages: body.messages ?? [],
      total: body.total ?? 0,
      limit: body.limit ?? limit,
      truncated: body.truncated ?? false,
      source: body.source === 'file' ? 'file' : 'memory',
      hasMore: body.hasMore === true,
      nextBefore: body.nextBefore ?? 0,
      nextSeq: body.nextSeq ?? 0,
    };
  },
  async audit(limit, filters?: AuditFilters) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (filters?.action) {
      query.set('action', filters.action);
    }
    if (filters?.actor) {
      query.set('actor', filters.actor);
    }
    if (filters?.before !== undefined && filters.before > 0) {
      query.set('before', String(filters.before));
    }
    const body = await readJson<{ audit?: AuditEntryView[] }>(
      await request(apiUrl(`/api/v1/audit?${query}`)),
    );
    return body.audit ?? [];
  },
  async logLevel() {
    const body = await readJson<{ level?: string }>(await request(apiUrl('/api/v1/log-level')));
    return body.level ?? 'info';
  },
  async setLogLevel(level) {
    /* 失败原因在服务端日志里，界面只要能拿到 true/false */
    const response = await request(apiUrl('/api/v1/log-level'), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: level,
    });
    return response.ok;
  },
};
