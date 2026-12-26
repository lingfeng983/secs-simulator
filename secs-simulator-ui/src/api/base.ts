/**
 * 请求基础设施：后端地址、错误类型、超时与统一入口。
 *
 * <p>域模块（sessions/configs/messages/hostsim）只写"哪个端点、什么形状"，
 * 超时、错误归一化与后端地址解析都在这里，避免每个端点各写一遍。</p>
 */

/** 后端地址的本地存储键；空串 = 同源（界面由后端托管时的默认）。 */
const API_BASE_KEY = 'secs-sim-api-base';

/** 桌面壳注入的后端地址；null = 未注入（浏览器环境或壳内后端未就绪）。 */
let runtimeApiBase: string | null = null;

/** 桌面壳启动时注入后端地址；注入后 readApiBase 以它为准，忽略 localStorage。 */
export function setRuntimeApiBase(base: string): void {
  runtimeApiBase = base;
}

/**
 * 桌面壳里的后端启动失败原因；非空时所有请求立刻失败，不再发出去。
 *
 * <p>壳内页面来自桌面壳自带的资源，「同源」指向的是那堆静态文件本身：本机后端没起来时
 * /api/* 会落到 index.html 上，浏览器拿到 200 + 一页 HTML，界面只好报
 * "200 返回的不是 JSON"——真正的原因（后端起不来）反而看不见。记下原因，
 * 让每条请求都带着它失败，横幅上就是能排查的那句话。</p>
 */
let runtimeApiFailure: string | null = null;

/** 记录 / 清除后端启动失败原因；传 null 表示恢复（切后端后页面会重载）。 */
export function setRuntimeApiFailure(reason: string | null): void {
  runtimeApiFailure = reason;
}

/**
 * localStorage 不可用时的内存兜底值。
 *
 * <p>浏览器禁用本地存储时（隐私模式、第三方 iframe、企业策略）读写都会抛
 * SecurityError。地址解析发生在<b>每一条</b>请求前面，一次抛错就是全部请求
 * 带着浏览器错误挂掉。先把值记在内存里，界面这一轮仍然能用。</p>
 */
let apiBaseMemory = '';

/** localStorage 不可用的原因（空串 = 可用）；出错时附在请求失败的提示里。 */
let storageFailure = '';

/** 当前使用的后端地址；空串表示同源。 */
export function readApiBase(): string {
  if (runtimeApiBase !== null) return runtimeApiBase;
  try {
    const stored = window.localStorage.getItem(API_BASE_KEY);
    storageFailure = '';
    return stored ?? apiBaseMemory;
  } catch (error) {
    /* 读不到就退回内存里的值（没有就是同源）：宁可地址猜错，也别让整页请求全挂 */
    storageFailure = (error as Error)?.message ?? 'localStorage 不可用';
    return apiBaseMemory;
  }
}

/**
 * 设置后端地址。
 *
 * <p>远程运行时后端的场景：完整安装包里的界面可以指向另一台机器上的后端，
 * 远程改配置、看曲线、发报文。写入后刷新页面生效。</p>
 */
export function saveApiBase(base: string): void {
  const trimmed = base.trim().replace(/\/+$/, '');
  try {
    if (trimmed === '') {
      window.localStorage.removeItem(API_BASE_KEY);
    } else {
      window.localStorage.setItem(API_BASE_KEY, trimmed);
    }
    storageFailure = '';
  } catch (error) {
    /* 存不下：先记在内存里，本次会话内仍然生效（刷新后会丢，界面另有提示） */
    storageFailure = (error as Error)?.message ?? 'localStorage 不可用';
  }
  apiBaseMemory = trimmed;
}

/** 拼出 API 地址：本地模式同源，远程模式带后端地址。 */
export function apiUrl(path: string): string {
  const base = readApiBase();
  return base === '' ? path : `${base}${path}`;
}

/* ---------- 操作者署名 ---------- */

/**
 * 操作者名字的本地存储键。
 *
 * <p>本工具不做鉴权（ADR-0018），这里存的名字只是「告诉别人这台设备是谁在改」：
 * 随请求带过去写进操作记录，让记录能回答"谁改的"。它不是凭据，也不带任何权限
 * （ADR-0023）。</p>
 */
const ACTOR_KEY = 'secs-sim-actor';

/** localStorage 不可用时的内存兜底（本次会话内仍然生效）。 */
let actorMemory = '';

/** 当前署的名字；空串 = 没署名（操作记录里记 local）。 */
export function readActor(): string {
  try {
    return window.localStorage.getItem(ACTOR_KEY) ?? actorMemory;
  } catch {
    /* 读不到就退回内存里的值：没有名字不影响任何功能 */
    return actorMemory;
  }
}

/** 设置署名；传空串清除。 */
export function saveActor(name: string): void {
  const trimmed = name.trim().slice(0, 40);
  try {
    if (trimmed === '') {
      window.localStorage.removeItem(ACTOR_KEY);
    } else {
      window.localStorage.setItem(ACTOR_KEY, trimmed);
    }
  } catch {
    /* 存不下：本次会话内仍然生效，刷新后会丢 */
  }
  actorMemory = trimmed;
}

/** 后端返回 {ok:false,error:"code"} 时的结构化错误;message 保持可读。 */
export class ApiError extends Error {
  readonly status: number;
  /** 后端的错误码字符串(如 forbidden / not-found);非包络响应为 ''。 */
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/* ---------- 请求超时 ---------- */

/** 默认请求超时：GET 与短命令 8 秒。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 8000;

/** 长操作（发送等 T3 回复、配置校验/保存、服务端压测）的宽限窗口。 */
export const LONG_REQUEST_TIMEOUT_MS = 60_000;

/**
 * 超时信号。
 *
 * <p>优先用 AbortSignal.timeout；老浏览器没有时自己造一个（不清理定时器也无妨：
 * 请求结束后 abort 已无副作用）。</p>
 */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/**
 * 合并「调用方的取消信号」与「超时信号」。
 *
 * <p>以前是 {@code init.signal ?? timeoutSignal(timeoutMs)}：调用方一旦自带 signal，
 * 超时就被整个顶掉——取消能用了，但一个不返回的后端会永远挂着（压测那类长请求
 * 尤其明显）。两个信号取或：谁先来算谁的。</p>
 */
function combineSignals(caller: AbortSignal | null | undefined, timeoutMs: number): AbortSignal {
  const timeout = timeoutSignal(timeoutMs);
  if (caller === null || caller === undefined) {
    return timeout;
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([caller, timeout]);
  }
  /* 老浏览器没有 AbortSignal.any：自己拼一个（同样是谁先来算谁的） */
  const controller = new AbortController();
  const relay = (source: AbortSignal): void => {
    if (!controller.signal.aborted) {
      controller.abort(source.reason);
    }
  };
  if (caller.aborted) {
    relay(caller);
    return controller.signal;
  }
  if (timeout.aborted) {
    relay(timeout);
    return controller.signal;
  }
  caller.addEventListener('abort', () => relay(caller));
  timeout.addEventListener('abort', () => relay(timeout));
  return controller.signal;
}

/** 是不是「调用方主动取消」：界面靠这个名字把「用户取消」与「真的失败」分开。 */
function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return (error as { name?: unknown } | null)?.name === 'AbortError';
}

/**
 * 所有请求的统一入口。
 *
 * <p>集中做两件事：超时（默认 8 秒，长操作由调用方传更大的 timeoutMs）与
 * 请求头。内部工具不做鉴权，因此这里不再注入任何凭据。调用方仍各自 catch
 * 并把错误转成 toast——这里不弹任何提示，避免同一个失败被弹两次。</p>
 *
 * <p>调用方自带 signal 时不再顶掉超时：两个信号取或，取消与超时都还管用。</p>
 */
export async function request(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  /* 壳内后端根本没起来：发出去只会拿到 HTML 兜底页，就地失败更诚实 */
  if (runtimeApiFailure !== null) {
    throw new ApiError(0, 'backend-unavailable', runtimeApiFailure);
  }
  const headers = new Headers(init.headers);
  const actor = readActor();
  if (actor !== '' && !headers.has('X-Secs-Actor')) {
    /* 浏览器不允许请求头带非 Latin-1 字符：中文名字先百分号编码，后端再解开 */
    headers.set('X-Secs-Actor', encodeURIComponent(actor));
  }
  const signal = combineSignals(init.signal, timeoutMs);
  try {
    return await fetch(url, { ...init, headers, signal });
  } catch (error) {
    /* 浏览器的超时是英文 DOMException，直接弹给用户看不懂 */
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new ApiError(408, 'timeout', `请求超时（${Math.round(timeoutMs / 1000)} 秒）：后端没有响应`);
    }
    /* 调用方主动取消：保留 AbortError，界面不要把它当成失败弹提示 */
    if (isAbortError(error)) {
      throw error;
    }
    /* 其余（网络断了、DNS 解析失败、CORS 被拒……）统一成 ApiError：
       界面各处都按 ApiError 取 status/code/message，抛裸 Error 会丢掉状态码。 */
    const detail = (error as Error)?.message ?? String(error);
    throw new ApiError(
      0,
      'network-error',
      `请求失败：${detail}${storageFailure === '' ? '' : `（${storageFailure}）`}`,
    );
  }
}

/**
 * 稳定错误码 → 人话。
 *
 * <p>后端的错误体统一是 {@code {"ok":false,"error":"<稳定码>"}}：码本身
 * 不含内部细节（库名、对端地址、栈），但直接甩给用户就是一堆看不懂的
 * kebab-case。这里把常用码翻成中文；没收录的码原样显示，
 * 至少比一整段 JSON 原文好读。</p>
 */
const ERROR_CODE_TEXT: Readonly<Record<string, string>> = {
  'bad-body': '请求体不是合法的 JSON',
  'bad-request': '请求参数不合法',
  'bad-sml': 'SML 报文解析失败',
  'bad-if-match': '并发保护用的 If-Match 头格式不对（请重新载入后再保存）',
  'bad-path': '路径不合法',
  'bad-json': '响应不是合法的 JSON',
  'body-too-large': '请求体太大',
  'request-timeout': '读取请求体超时',
  'method-not-allowed': '这个接口不支持该操作',
  'not-found': '找不到该资源',
  'conflict': '与当前状态冲突',
  'forbidden': '没有权限',
  'unauthorized': '没有凭据',
  'cross-origin-write-blocked': '跨站写请求被拒绝',
  'internal-error': '服务端内部错误',
  'network-error': '连不上后端',
  'timeout': '请求超时',
  'empty-body': '服务端返回了空响应',
  'backend-unavailable': '后端没起来',
  'revision-conflict': '配置在编辑期间被其他窗口改过，请重新载入',
  'cycle-running-guard': '有变量正被运行中的周期引用，请先停止周期',
  'ecv-overwrite': '会覆盖主机写入的常量值',
  'param-template-conflict': '参数模板内容冲突',
  'invalid-collector-config': '采集配置不合法',
  'missing-id': '缺少 id',
  'missing-id-parameter': '缺少 id 参数',
  'update-check-failed': '检查更新失败',
  'update-check-unavailable': '当前后端不支持检查更新',
  'bad-refresh': '刷新参数不合法',
};

/**
 * 失败响应 → {@link ApiError}：错误码取 body.error，缺失时留空串。
 *
 * <p>body.error 现在是稳定代码；人话由 {@link ERROR_CODE_TEXT} 翻译。
 * 若后端仍回一句中文说明（个别端点），原样保留——它比代码更像结论。</p>
 */
async function apiErrorFrom(response: Response): Promise<ApiError> {
  const text = await response.text();
  let code = '';
  let detail = '';
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof body.error === 'string') {
      code = body.error;
    }
    /* message 只在它不含内部细节时才用：后端已经保证只回固定文案，
       个别旧端点仍回一句中文说明——那句比代码更像结论，保留。 */
    if (typeof body.message === 'string' && body.message !== '') {
      detail = body.message;
    }
  } catch {
    /* 非 JSON 响应(网关错误页等)没有错误码 */
  }
  const human = detail !== ''
    ? detail
    : (ERROR_CODE_TEXT[code] ?? code);
  const reason = human !== code
    ? human
    : (text.trim() === '' ? '没有更多说明' : text.slice(0, 200));
  return new ApiError(response.status, code, `${response.status} ${reason}`);
}

/**
 * 成功响应 → JSON：空正文与非法 JSON 各自给出可读的 {@link ApiError}。
 *
 * <p>状态码 200 不代表 body 是 JSON：静态资源兜底会把拼错的端点回成一页 HTML，
 * 反向代理也可能塞个错误页。直接 response.json() 抛的是 SyntaxError
 * （"Unexpected token '<'"），那东西弹到界面上等于没提示。</p>
 */
async function parseJsonBody<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (text.trim() === '') {
    /* 以前返回 undefined as T，调用方随后 body.sessions 直接抛
       "Cannot read properties of undefined"，用户看到的是 TypeError 而不是
       "响应为空"。空正文只对 204/205 合法，其余按协议错误处理。 */
    if (response.status === 204 || response.status === 205) {
      return undefined as T;
    }
    throw new ApiError(response.status, 'empty-body', `${response.status} 响应为空（不是预期的接口数据）`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    /* 200 却不是 JSON：最常见的两种是"地址指到了静态页"和"反代塞了错误页"。
       把 HTML 原文直接弹出去，用户看到的是一堆尖括号，不知道该动哪里。 */
    const looksHtml = /^<(!doctype\s+html|html)/i.test(text.trim());
    throw new ApiError(
      response.status,
      'bad-json',
      looksHtml
        ? `${response.status} 拿到的是网页而不是接口数据（后端地址指错了，或后端没启动）：${text.trim().slice(0, 80)}`
        : `${response.status} 返回的不是 JSON：${text.slice(0, 120)}`,
    );
  }
}

/** 解析成功响应为 JSON；失败响应统一转成带错误码的 {@link ApiError}。 */
export async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw await apiErrorFrom(response);
  }
  return parseJsonBody<T>(response);
}

/**
 * 与 {@link readJson} 相同，但允许额外状态码也算成功。
 *
 * <p>批量新建设备回的是 207（多状态：一部分成功一部分失败），那也是"有结果"，
 * 不能当失败抛掉。</p>
 *
 * @param allowed 额外算作成功的状态码
 */
export async function readJsonAllow<T>(response: Response, allowed: readonly number[] = []): Promise<T> {
  if (!response.ok && !allowed.includes(response.status)) {
    throw await apiErrorFrom(response);
  }
  return parseJsonBody<T>(response);
}

/**
 * 取响应体里的必填字段；缺了就是协议不对，不能让 undefined 流到界面上。
 *
 * <p>以前这里是 {@code body.hostId ?? ''}：字段缺失时悄悄变成空串，
 * 上层拿空 id 去拼 URL，界面表现成"连到了一台不存在的设备"，
 * 而且 SSE 那条路会拿着 {@code ticket=undefined} 一直重连。</p>
 *
 * <p>参数是<b>字段值</b>而不是字段名：字段名是协议里的实现词
 * （{@code hostId} 之类），拼进错误提示里既刺眼又会被文案门禁拦下。
 * 缺哪个字段，调用点自己用 label 说清楚。</p>
 *
 * @param value  字段值
 * @param label  给人看的名字（错误提示里用）
 * @param status 响应状态码（写进 ApiError）
 */
export function requireText(
  value: unknown,
  label: string,
  status = 200,
): string {
  if (typeof value !== 'string' || value === '') {
    throw new ApiError(status, 'missing-field', `响应里缺少${label}`);
  }
  return value;
}

/** 命令类端点：界面只关心状态码，失败原因在响应体或服务端日志里。 */
export function commandStatus(response: Response): number {
  return response.status;
}

/**
 * 采集器结果：{@code {ok,error?,message?}}。
 *
 * <p>后端的 {@code error} 是稳定代码（invalid-collector-config 等），
 * {@code message} 才是给人看的原因——提示优先取 message；
 * 没有 message 时用 {@link ERROR_CODE_TEXT} 把码翻成人话，
 * 免得用户看到一串 kebab-case。</p>
 */
export function parseCollectorResult(text: string): { ok: boolean; error?: string } {
  try {
    const body = JSON.parse(text) as { ok?: boolean; error?: string; message?: string };
    const raw = body.message ?? body.error ?? '';
    return {
      ok: body.ok === true,
      error: raw === '' ? undefined : (body.message !== undefined && body.message !== ''
        ? body.message
        : (ERROR_CODE_TEXT[raw] ?? raw)),
    };
  } catch {
    return { ok: false, error: text.slice(0, 200) };
  }
}
