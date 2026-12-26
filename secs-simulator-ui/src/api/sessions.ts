/**
 * 会话域端点：健康、会话增删改查、目录/预览、计划启停、手动发送、压测、总览。
 *
 * <p>都是"某台设备"上的操作；配置与主机模拟见 {@code configs.ts} / {@code hostsim.ts}。</p>
 */

import type {
  ActiveAlarm,
  ApiClient,
  BurstAccepted,
  BurstStatus,
  Catalog,
  CycleRuntimeView,
  DeviceBatchActionOutcome,
  DeviceLinkState,
  EditingClaim,
  EventPlanView,
  Health,
  OverviewRow,
  PreviewData,
  SentMessageResult,
  SessionBulkResult,
  SessionSummary,
} from './types';
import { apiUrl, commandStatus, LONG_REQUEST_TIMEOUT_MS, readJson, readJsonAllow, request } from './base';

type SessionApi = Pick<
  ApiClient,
  | 'health'
  | 'sessions'
  | 'createSession'
  | 'bulkSessions'
  | 'batchDevices'
  | 'closeSession'
  | 'connectDevice'
  | 'setDeviceOnline'
  | 'deviceLink'
  | 'editingList'
  | 'claimEditing'
  | 'releaseEditing'
  | 'reloadSession'
  | 'trigger'
  | 'alarm'
  | 'activeAlarms'
  | 'catalog'
  | 'preview'
  | 'events'
  | 'setEventEnabled'
  | 'cycle'
  | 'cycleStart'
  | 'cycleStop'
  | 'sendSml'
  | 'overview'
  | 'burst'
  | 'burstStatus'
>;

/**
 * 活动报警清单的地址（v2 设备运行时端点）。
 *
 * <p>传的是会话 id，与其它 v2 设备调用（setDeviceOnline 等）同源；
 * 后端 sessionOf 对会话 id / 设备 id / 配置名 stem 三种写法都能解析。</p>
 */
function activeAlarmsUrl(sessionId: string): string {
  return apiUrl(`/api/v2/devices/${encodeURIComponent(sessionId)}/runtime/alarms`);
}

export const sessionApi: SessionApi = {
  async health() {
    return readJson<Health>(await request(apiUrl('/api/v1/health')));
  },
  async sessions() {
    const body = await readJson<{ sessions: SessionSummary[] }>(
      await request(apiUrl('/api/v1/sessions')),
    );
    return body.sessions ?? [];
  },
  async createSession(config, overrides) {
    /* 失败原因全在服务端日志里，界面只报状态码与文案，不自己猜 */
    return commandStatus(
      await request(apiUrl('/api/v1/sessions'), {
        method: 'POST',
        body: JSON.stringify({ config, ...overrides }),
      }, LONG_REQUEST_TIMEOUT_MS),
    );
  },
  async bulkSessions(params) {
    /* 最多 100 台一起建，8 秒不够 */
    const response = await request(apiUrl('/api/v1/sessions/bulk'), {
      method: 'POST',
      body: JSON.stringify(params),
    }, LONG_REQUEST_TIMEOUT_MS);
    /* 207 = 多状态（一部分建成一部分没建成），那也是结果不是失败 */
    return readJsonAllow<SessionBulkResult>(response, [207]);
  },
  async batchDevices(action, devices, options) {
    /* 后端顺序执行整批：十台重启很容易超过 8 秒，用长超时 */
    const body: Record<string, unknown> = { action, devices };
    if (options?.source !== undefined) {
      body.source = options.source;
    }
    if (options?.portBase !== undefined) {
      body.portBase = options.portBase;
    }
    if (options?.deviceIdBase !== undefined) {
      body.deviceIdBase = options.deviceIdBase;
    }
    return readJson<DeviceBatchActionOutcome>(
      await request(apiUrl('/api/v2/devices/batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      }, LONG_REQUEST_TIMEOUT_MS),
    );
  },
  async closeSession(sessionId) {
    /* 3.0 起这条 v1 端点的语义是「断开链路」：设备不消失，可再连。
       后端会带 Deprecation 头，迁移到 v2 的 link/disconnect 放在下一轮。 */
    return commandStatus(
      await request(apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}`), {
        method: 'DELETE',
      }),
    );
  },
  async connectDevice(deviceId) {
    /* 建链可能要等主机 SELECT（被动监听则只绑端口），8 秒容易误判 */
    return commandStatus(
      await request(apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/link/connect`), {
        method: 'POST',
      }, LONG_REQUEST_TIMEOUT_MS),
    );
  },
  async setDeviceOnline(deviceId, online) {
    /* GEM 的上线/下线：只动控制状态，链路与端口都不动。
       链路没建立时后端回 409（没有主机就没有"在线"可言），由调用方提示。 */
    return commandStatus(
      await request(
        apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/link/${online ? 'online' : 'offline'}`),
        { method: 'POST' },
      ),
    );
  },
  async deviceLink(deviceId) {
    const response = await request(
      apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/link`),
    );
    if (response.status === 404) {
      /* 设备从来没启动过：这是诊断里"没启动"这个结论的来源，不是错误 */
      return null;
    }
    return readJson<DeviceLinkState>(response);
  },
  async editingList() {
    const body = await readJson<{ items?: EditingClaim[] }>(
      await request(apiUrl('/api/v2/devices/editing')),
    );
    return body.items ?? [];
  },
  async claimEditing(device) {
    return commandStatus(
      await request(apiUrl(`/api/v2/devices/${encodeURIComponent(device)}/editing`), {
        method: 'POST',
      }),
    );
  },
  async releaseEditing(device) {
    return commandStatus(
      await request(apiUrl(`/api/v2/devices/${encodeURIComponent(device)}/editing`), {
        method: 'DELETE',
      }),
    );
  },
  async reloadSession(sessionId) {
    /* 重载要重新编译配置并重建连接，8 秒容易误判 */
    return commandStatus(
      await request(apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}/reload`), {
        method: 'POST',
      }, LONG_REQUEST_TIMEOUT_MS),
    );
  },
  async trigger(sessionId, ceid) {
    /* v2 运行时端点；sessionOf 兼容会话 id（ses_）/配置名/设备 id，调用方不用换 id 语义 */
    return commandStatus(
      await request(apiUrl(`/api/v2/devices/${encodeURIComponent(sessionId)}/runtime/ceid/${ceid}`), {
        method: 'POST',
      }),
    );
  },
  async alarm(sessionId, alid, set, text, category) {
    /* v2 用方法表达方向：POST 置位、DELETE 清除；文本与类别仍走 query */
    const query = new URLSearchParams({
      text,
      category: String(category),
    });
    return commandStatus(
      await request(
        apiUrl(`/api/v2/devices/${encodeURIComponent(sessionId)}/runtime/alarm/${alid}?${query}`),
        { method: set ? 'POST' : 'DELETE' },
      ),
    );
  },
  async activeAlarms(sessionId) {
    /* v2 统一对象形状：{"alarms":[…]}（按 ALID 升序），不再兼容裸数组 */
    const body = await readJson<{ alarms: ActiveAlarm[] }>(
      await request(activeAlarmsUrl(sessionId)),
    );
    return body.alarms ?? [];
  },
  async catalog(sessionId) {
    const body = await readJson<Partial<Catalog>>(
      await request(apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}/catalog`)),
    );
    /* 每个字段都要兜底：老后端没有 catalog 端点时缺字段，缺了就当默认值，
       总比整个面板崩掉强 */
    return {
      ceids: body.ceids ?? [],
      reports: body.reports ?? [],
      svids: body.svids ?? [],
      hostReports: body.hostReports ?? 0,
      hostLinks: body.hostLinks ?? 0,
      hostAllDisabled: body.hostAllDisabled ?? false,
    };
  },
  async preview(sessionId, fromMs, toMs, buckets, svids, withEvents, planId) {
    const query = new URLSearchParams({
      session: sessionId,
      from: String(fromMs),
      to: String(toMs),
      buckets: String(buckets),
    });
    if (svids && svids.length > 0) {
      query.set('svids', svids.join(','));
    }
    if (withEvents === false) {
      query.set('withEvents', 'false');
    }
    if (planId !== undefined && planId !== '') {
      query.set('plan', planId);
    }
    return readJson<PreviewData>(
      await request(apiUrl(`/api/v1/preview?${query}`), {}, LONG_REQUEST_TIMEOUT_MS),
    );
  },
  async events(sessionId) {
    const body = await readJson<{ events?: EventPlanView[] }>(
      await request(apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}/events`)),
    );
    return body.events ?? [];
  },
  async setEventEnabled(sessionId, planId, enabled) {
    const query = new URLSearchParams({ enabled: String(enabled) });
    return commandStatus(
      await request(
        apiUrl(`/api/v2/devices/${encodeURIComponent(sessionId)}/runtime/plans/${encodeURIComponent(planId)}/enabled?${query}`),
        { method: 'POST' },
      ),
    );
  },
  async cycle(deviceId: string): Promise<CycleRuntimeView | null> {
    const response = await request(
      apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/cycle`),
    );
    if (response.status === 404) {
      /* 设备没启动（没有运行态） */
      return null;
    }
    return readJson<CycleRuntimeView>(response);
  },
  async cycleStart(deviceId: string) {
    return commandStatus(
      await request(apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/cycle/start`), {
        method: 'POST',
      }),
    );
  },
  async cycleStop(deviceId: string) {
    return commandStatus(
      await request(apiUrl(`/api/v2/devices/${encodeURIComponent(deviceId)}/cycle/stop`), {
        method: 'POST',
      }),
    );
  },
  async sendSml(sessionId, sml) {
    /* W 位要等主机回复（T3），不能用 8 秒的短超时把正常等待判成失败 */
    const response = await request(apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}/message`), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: sml,
    }, LONG_REQUEST_TIMEOUT_MS);
    /* 失败也走同一条路：状态码与错误码都在 ApiError 里，界面各处统一取 */
    return readJsonAllow<SentMessageResult>(response);
  },
  async overview() {
    /* 不吞错:工作台拉不到聚合数据时要让调用方知道,而不是显示"没有设备" */
    const body = await readJson<{ sessions?: OverviewRow[] }>(
      await request(apiUrl('/api/v1/overview')),
    );
    return body.sessions ?? [];
  },
  async burst(sessionId, payload, signal) {
    /* 压测在服务端后台执行：这里的响应只是"受理"，最终统计由 burstStatus 轮询取回。
       调用方的取消信号必须传下去：面板卸载/用户取消时，别让这条请求还挂着。 */
    const response = await request(
      apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}/burst`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal,
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
    /* 失败（409 = 该会话已有压测在跑）也走同一条路：状态码必须留在错误里，
       上层正是靠 (error as {status?:number}).status === 409 判断"接着轮询那一轮"。 */
    return readJsonAllow<BurstAccepted>(response);
  },
  async burstStatus(sessionId) {
    return readJson<BurstStatus>(
      await request(apiUrl(`/api/v1/sessions/${encodeURIComponent(sessionId)}/burst`)),
    );
  },
};
