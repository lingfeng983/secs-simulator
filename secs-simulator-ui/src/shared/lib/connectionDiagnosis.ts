/**
 * 连接诊断：把「主机为什么连不上」拆成四步，逐项给状态与下一步。
 *
 * <p>主机连不上时，界面上原先只有一个「启动 / 离线 / 在线」徽标，
 * 用户得自己猜卡在哪一环：设备没启动？端口被占了？主机填错了端口？还是设备没上线？
 * 这里按链路建立的顺序排成四步——设备已启动 → 端口在监听 → 主机已连接 → 设备在线——
 * 每一步说清"现在是什么状态"和"下一步做什么"，能直接点的动作也标出来。</p>
 *
 * <p>纯函数：输入是清单里的会话行加链路相位，不碰网络，页面只负责把结果画出来。</p>
 */

/** 诊断的一步。 */
export interface DiagnosisStep {
  key: 'started' | 'listening' | 'connected' | 'online';
  title: string;
  /** ok = 这一步通了；fail = 卡在这一步；wait = 上一步还没通，轮到它还早。 */
  status: 'ok' | 'fail' | 'wait';
  /** 现在是什么状态。 */
  detail: string;
  /** 下一步做什么；这一步已经通过时为空。 */
  next: string;
  /** 徽标文案与是否按故障红渲染：用户主动未启动只是「未启动」，不是故障。 */
  badge: string;
  fault: boolean;
  /** 这一步能直接点的动作；没有就留空。 */
  action: 'start' | 'relisten' | 'hosts' | 'online' | '';
}

export interface DiagnosisInput {
  /** 清单里有没有这台设备的会话（没有 = 从来没启动过）。 */
  hasSession: boolean;
  /** 会话状态：CREATED / OPENING / OPEN / CLOSING / DISCONNECTED / CLOSED / FAILED。 */
  state: string;
  /** 链路相位：STOPPED / STARTING / LISTENING / CONNECTED / DISCONNECTED / FAILED；读不到为 ''。 */
  phase: string;
  /** GEM 控制状态：OFFLINE / COMMUNICATING / ONLINE。 */
  controlState: string;
  /** 主机是否已建链。 */
  hasPeer: boolean;
  /** 最近一次错误（端口绑定失败等）。 */
  lastError: string;
  /** 这台设备配置的端口。 */
  port: number;
  /** 这台设备配置的设备编号（device-id）。 */
  deviceId: number;
}

/** 给每一步补徽标文案与故障标记：单纯「未启动」与前置未完成不标红。 */
function withBadge(step: StepDraft): DiagnosisStep {
  if (step.status === 'ok') {
    return { ...step, badge: '正常', fault: false };
  }
  if (step.status === 'wait') {
    return { ...step, badge: '待前置项完成', fault: false };
  }
  const benignNotStarted = step.key === 'started'
    && (step.detail === '设备还没有启动'
      || (!step.detail.includes('启动失败') && step.detail !== '设备没有在跑（当前：正在启动）' && !step.detail.includes('，')));
  if (benignNotStarted) {
    return { ...step, badge: '未启动', fault: false };
  }
  return { ...step, badge: '卡在这里', fault: true };
}

type StepDraft = Omit<DiagnosisStep, 'badge' | 'fault'>;

/** 会话状态的中文说法。 */
function sessionStateLabel(state: string): string {
  switch (state) {
    case 'CREATED':
      return '还没启动';
    case 'OPENING':
      return '正在启动';
    case 'OPEN':
      return '运行中';
    case 'CLOSING':
      return '正在停止';
    case 'DISCONNECTED':
      return '已断开';
    case 'CLOSED':
      return '已关闭';
    case 'FAILED':
      return '启动失败';
    default:
      return state === '' ? '未知' : state;
  }
}

/**
 * 逐项诊断，返回固定顺序的四步。
 *
 * @param input 会话行与链路相位
 * @return 四步诊断（设备已启动 / 端口在监听 / 主机已连接 / 设备在线）
 */
export function diagnose(input: DiagnosisInput): DiagnosisStep[] {
  const running = input.state === 'OPEN' || input.state === 'OPENING';

  const started: StepDraft = running
    ? { key: 'started', title: '设备启动', status: 'ok', detail: '设备在跑', next: '', action: '' }
    : {
      key: 'started',
      title: '设备启动',
      status: 'fail',
      detail: input.hasSession
        ? `设备没有在跑（当前：${sessionStateLabel(input.state)}${input.lastError === '' ? '' : `，${input.lastError}`}）`
        : '设备还没有启动',
      next: input.hasSession ? '点「启动」重新拉起端口监听' : '点「启动」：启动后设备才会去监听端口',
      action: 'start',
    };

  const listeningOk = running && (input.phase === 'LISTENING' || input.phase === 'CONNECTED');
  let listening: StepDraft;
  if (!running) {
    listening = {
      key: 'listening',
      title: '端口监听',
      status: 'wait',
      detail: '设备启动后才会去监听端口',
      next: '先完成上一步',
      action: '',
    };
  } else if (listeningOk) {
    listening = {
      key: 'listening',
      title: '端口监听',
      status: 'ok',
      detail: `正在监听端口 ${input.port}`,
      next: '',
      action: '',
    };
  } else if (input.phase === 'STARTING') {
    listening = {
      key: 'listening',
      title: '端口监听',
      status: 'wait',
      detail: '正在绑定端口',
      next: '稍等一下再点「刷新」',
      action: '',
    };
  } else if (input.phase === 'FAILED') {
    listening = {
      key: 'listening',
      title: '端口监听',
      status: 'fail',
      detail: `端口 ${input.port} 没绑上${input.lastError === '' ? '' : `：${input.lastError}`}`,
      next: `端口可能被别的程序占用：停掉占用端口 ${input.port} 的程序后点「重新监听」，或换一个新端口后重载这台设备`,
      action: 'relisten',
    };
  } else {
    listening = {
      key: 'listening',
      title: '端口监听',
      status: 'fail',
      detail: input.phase === '' ? '读不到端口监听状态' : `端口 ${input.port} 没有在监听`,
      next: '点「重新监听」重新绑定端口',
      action: 'relisten',
    };
  }

  const connectedOk = listeningOk && (input.phase === 'CONNECTED' || input.hasPeer);
  const connected: StepDraft = !listeningOk
    ? {
      key: 'connected',
      title: '主机连接',
      status: 'wait',
      detail: '端口监听起来之后，主机才连得上',
      next: '先完成上一步',
      action: '',
    }
    : connectedOk
      ? { key: 'connected', title: '主机连接', status: 'ok', detail: '主机已建立连接', next: '', action: '' }
      : {
        key: 'connected',
        title: '主机连接',
        status: 'fail',
        detail: '还没有主机连上来',
        next: `在「主机清单」里新建一台主机：地址填这台设备所在的机器，端口 ${input.port}${input.deviceId > 0 ? `，设备编号 ${input.deviceId}` : ''}；确认主机侧填的与这里一致`,
        action: 'hosts',
      };

  let online: StepDraft;
  if (input.controlState === 'ONLINE') {
    online = {
      key: 'online',
      title: '设备上线',
      status: 'ok',
      detail: '设备在线，事件与报警会正常上报',
      next: '',
      action: '',
    };
  } else if (!connectedOk) {
    online = {
      key: 'online',
      title: '设备上线',
      status: 'wait',
      detail: '主机连上之后才能上线',
      next: '先完成上一步',
      action: '',
    };
  } else {
    online = {
      key: 'online',
      title: '设备上线',
      status: 'fail',
      detail: input.controlState === 'COMMUNICATING' ? '主机已连上，但设备还没上线' : '设备当前是离线',
      next: '让主机发上线请求，或点「上线」',
      action: 'online',
    };
  }

  return [started, listening, connected, online].map(withBadge);
}
