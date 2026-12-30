import { useEffect, useRef, useState } from 'react';
import type { SentMessageResult } from '../../api';
import { Panel } from '../../shared/ui/Panel';
import { PresetSelect } from '../../shared/ui/PresetSelect';
import { SmlResult } from '../../shared/ui/SmlResult';
import type { PanelBaseProps } from './types';

/**
 * 常用的远程命令（S2F41 RCMID 预设，E30 常用集）。
 *
 * <p>点一下填进编辑框再发，参数（如批次号）可直接改。</p>
 */
const REMOTE_COMMANDS: ReadonlyArray<{ label: string; rcmdid: number; note: string }> = [
  { label: 'START', rcmdid: 1, note: '开始处理' },
  { label: 'STOP', rcmdid: 2, note: '停止处理' },
  { label: 'PAUSE', rcmdid: 3, note: '暂停' },
  { label: 'RESUME', rcmdid: 4, note: '恢复' },
  { label: 'CANCEL', rcmdid: 5, note: '取消' },
];

const EXAMPLES: ReadonlyArray<{ label: string; sml: string }> = [
  {
    label: 'S6F11 事件上报',
    sml: 'S6F11 W\n<L\n  <U4 0>\n  <U4 2001>\n  <L>.\n>.',
  },
  {
    label: 'S6F1 Trace 数据',
    sml: 'S6F1 W\n<L\n  <U2 1>\n  <U2 1>\n  <L\n    <F4 181.5>\n  >\n>.',
  },
  {
    label: 'S5F1 报警',
    sml: 'S5F1 W\n<L\n  <B 0x81>\n  <U2 1001>\n  <A "ON FIRE">\n>.',
  },
  { label: 'S1F1（测试链路）', sml: 'S1F1 W.' },
  { label: '时钟同步 S2F17（测试链路）', sml: 'S2F17 W.' },
  { label: 'S2F41（测试链路）', sml: 'S2F41 W\n<L\n  <U4 1>\n  <A "SIM">\n>.' },
];

/** 远程命令的 SML 骨架:填 RCMID 即可发送。 */
function remoteCommandSml(rcmdid: number): string {
  const NL = String.fromCharCode(10);
  return 'S2F41 W' + NL + '<L' + NL + '  <U4 ' + rcmdid + '>' + NL + '  <A "SIM">' + NL + '>.';
}

/** 报文头：stream/function 缺失或非有限时显示「—」，不向用户输出 undefined。 */
function sendHeader(result: SentMessageResult, session: string): string {
  const stream = Number.isFinite(result.stream) ? result.stream : '—';
  const func = Number.isFinite(result.function) ? result.function : '—';
  return `发送 ${session}  S${stream}F${func}${result.wbit ? ' W' : ''}`;
}

/**
 * 手动与压测发送面板。
 *
 * <p>发出去之后，"发出去了但主机没回"和"根本没发出去"是两回事，
 * 必须分开说：结果区把回复内容、超时与否、耗时都列出来。
 * 常用预设留在按钮上,示例 S2F41 与五个远程命令收进下拉;
 * 压测（单条 SML 循环 / 事件上报循环）都在本面板，服务端循环消除 HTTP 往返失真。</p>
 */
export function SendPanel({ backend, notifier }: PanelBaseProps): JSX.Element {
  const [draft, setDraft] = useState('S1F1 W.');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SentMessageResult | null>(null);
  const [error, setError] = useState('');
  /* 自定义消息压测 */
  const [stressCount, setStressCount] = useState('100');
  const [stressInterval, setStressInterval] = useState('0');
  const [stressRunning, setStressRunning] = useState(false);
  const [stressResult, setStressResult] = useState<string | null>(null);
  /* 事件上报压测（原「事件与报告」页迁入） */
  const [burstCeid, setBurstCeid] = useState('');
  const [burstCount, setBurstCount] = useState('100');
  const [burstInterval, setBurstInterval] = useState('0');
  const [burstRunning, setBurstRunning] = useState(false);
  /* 卸载时中止压测轮询：组件都没了就不该继续打后端、弹提示。
     两种压测各持一份 controller：以前共用一个，起一个就把另一个静默掐掉，
     用户看着"压测中…"的按钮消失，却不知道另一轮已经没了。 */
  const stressAbortRef = useRef<AbortController | null>(null);
  const burstAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    stressAbortRef.current?.abort();
    burstAbortRef.current?.abort();
  }, []);

  const { activeSession, catalog } = backend;
  const disabled = activeSession === '';
  const ceidRows = catalog?.ceids ?? [];

  /** 对某个 CEID 在服务端循环手动上报。 */
  const runBurst = async () => {
    const ceid = Number.parseInt(burstCeid, 10);
    const count = Number.parseInt(burstCount, 10);
    if (!Number.isFinite(ceid) || ceid < 1) {
      notifier.error('CEID 必须是正整数');
      return;
    }
    if (!Number.isFinite(count) || count < 1 || count > 5000) {
      notifier.error('次数要在 1..5000 之间');
      return;
    }
    setBurstRunning(true);
    /* 只中止"上一轮 CEID 压测"，不碰消息压测：两种压测互不相干 */
    burstAbortRef.current?.abort();
    const controller = new AbortController();
    burstAbortRef.current = controller;
    if (stressRunning) {
      notifier.info('消息压测仍在运行', '两轮压测各自独立，可以同时跑，结果分别显示。');
    }
    try {
      const stats = await backend.burst(activeSession, {
        kind: 'ceid',
        ceid,
        count,
        intervalMs: Number.parseInt(burstInterval, 10) || 0,
      }, controller.signal);
      notifier.info(`压测完成：成功 ${stats.sent} / 失败 ${stats.failed}${(stats.skipped ?? 0) > 0 ? ` / 跳过 ${stats.skipped}` : ''}`);
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        /* 被取消：明确说一声，别让用户对着一个不再动的进度发愣 */
        notifier.info('CEID 压测已取消');
      } else {
        notifier.error(`压测失败：${(error as Error).message}`);
      }
    } finally {
      if (burstAbortRef.current === controller) {
        burstAbortRef.current = null;
      }
      setBurstRunning(false);
    }
  };

  /** 把编辑框里的这条消息在服务端循环发送 N 次,统计成功率与延迟。 */
  const runStress = async () => {
    const count = Number.parseInt(stressCount, 10);
    if (draft.trim() === '') {
      notifier.error('SML 不能为空');
      return;
    }
    if (!Number.isFinite(count) || count < 1 || count > 5000) {
      notifier.error('次数要在 1..5000 之间');
      return;
    }
    setStressRunning(true);
    setStressResult(null);
    /* 只中止"上一轮消息压测"，不碰 CEID 压测 */
    stressAbortRef.current?.abort();
    const controller = new AbortController();
    stressAbortRef.current = controller;
    if (burstRunning) {
      notifier.info('CEID 压测仍在运行', '两轮压测各自独立，可以同时跑，结果分别显示。');
    }
    try {
      const stats = await backend.burst(activeSession, {
        kind: 'message',
        sml: draft,
        count,
        intervalMs: Number.parseInt(stressInterval, 10) || 0,
      }, controller.signal);
      setStressResult(`压测完成：成功 ${stats.sent} / 失败 ${stats.failed} / 跳过 ${stats.skipped ?? 0}（未上线 ${stats.skippedOffline ?? 0}、禁用 ${stats.skippedDisabled ?? 0}）/ 总耗时 ${stats.durationMs}ms / P50 ${stats.latencyP50}ms / P95 ${stats.latencyP95}ms`);
      notifier.info(`压测完成：成功 ${stats.sent} / 失败 ${stats.failed}${(stats.skipped ?? 0) > 0 ? ` / 跳过 ${stats.skipped}` : ''}`);
    } catch (burstError) {
      if ((burstError as Error).name === 'AbortError') {
        notifier.info('压测发送已取消');
      } else {
        notifier.error(`压测失败：${(burstError as Error).message}`);
      }
    } finally {
      if (stressAbortRef.current === controller) {
        stressAbortRef.current = null;
      }
      setStressRunning(false);
    }
  };

  const onSend = async () => {
    if (disabled || draft.trim() === '') {
      return;
    }
    if (backend.client === null) {
      notifier.error('发送失败', '后端未连接');
      return;
    }
    setBusy(true);
    setError('');
    setResult(null);
    try {
      /* 直接走原始 API：后端包装层会弹一条完整的「S1F1 -> S1F2 / 耗时 …」toast，
         与本面板的结果区内容重复。这里结果区展示全部细节，toast 只留一句「已发送」。 */
      const sent = await backend.client.sendSml(activeSession, draft);
      setResult(sent);
      notifier.info('已发送');
    } catch (sendError) {
      /* 错误 toast 仍要弹：结果区只留详情，右下角给出即时反馈 */
      notifier.error('发送失败', (sendError as Error).message);
      setError((sendError as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel id="panel-send" title="手动发送" headless>
      {/* 禁用原因写在最上面：按钮全灰时用户最想知道的是"怎么才能点" */}
      {disabled && (
        <p className="hint" role="status">
          还没有选中已启动的设备：到设备清单点「启动」后，这里才能发送报文与跑压测。
        </p>
      )}
      {/* 预设是"填内容"的工具，不是面板动作：放在编辑器上方更贴近使用位置 */}
      <div className="editor-tools" role="group" aria-label="发送预设">
        <span className="editor-tools-label">快速填入</span>
        {[EXAMPLES[0], EXAMPLES[1], EXAMPLES[3]].map((example) => (
          <button
            key={example.label}
            type="button"
            className="chip"
            onClick={() => setDraft(example.sml)}
            disabled={disabled}
            title={example.label === EXAMPLES[3].label ? '让设备用主机时间对钟（S2F18 回当前时间）' : undefined}
          >
            {example.label}
          </button>
        ))}
        <PresetSelect
          disabled={disabled}
          ariaLabel="更多发送预设"
          groups={[
            {
              label: '示例',
              items: [{ label: EXAMPLES[2].label, value: EXAMPLES[2].sml }],
            },
            {
              label: '远程命令（S2F41，参数可再改）',
              items: REMOTE_COMMANDS.map((command) => ({
                label: `${command.label}（RCMID ${command.rcmdid} · ${command.note}）`,
                value: remoteCommandSml(command.rcmdid),
              })),
            },
          ]}
          onPick={setDraft}
        />
      </div>
      <textarea
        className="sml-editor"
        spellCheck={false}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={'S1F1 W.\n<L\n  <B 0x81>\n>.'}
        aria-label="SML 报文内容"
        title="报文头写 SxFy，可带 W；数据项支持 L/A/B/BOOLEAN/I1..I8/U1..U8/F4/F8。W 位会等 T3，没有对端时服务端回 409。同一条消息要重复发送就用下面的压测。"
      />
      {/* 发送按钮 + 结果紧跟编辑器：发完立刻在视线内看到回复，不用往下找面板头部 */}
      <div className="send-actions">
        <button
          type="button"
          className="primary"
          onClick={() => void onSend()}
          disabled={disabled || busy || draft.trim() === ''}
          title="发送到选中的会话（W 位会等待回复）"
        >
          {busy ? '发送中…' : '发送 SML'}
        </button>
        <span className="hint-inline">W 位会等待回复；结果就显示在这里</span>
      </div>
      {error !== '' && (
        <pre className="sml-result error-result">发送失败：{error}</pre>
      )}
      {result !== null && (
        <SmlResult header={sendHeader(result, activeSession)} result={result} peerLabel="主机" />
      )}

      <h3 className="sub-title">压测发送（服务端循环这条消息）</h3>
      <div className="toolbar">
        <label className="field">
          次数
          <input value={stressCount} onChange={(event) => setStressCount(event.target.value)} inputMode="numeric" />
        </label>
        <label className="field">
          间隔 ms
          <input value={stressInterval} onChange={(event) => setStressInterval(event.target.value)} inputMode="numeric" title="0 = 全速" />
        </label>
        <button
          type="button"
          className="primary"
          disabled={disabled || stressRunning || draft.trim() === ''}
          onClick={() => void runStress()}
          title="在服务端循环发送编辑框里这条 SML，消除 HTTP 往返失真"
        >
          {stressRunning ? '压测中…' : '压测发送'}
        </button>
      </div>
      {stressResult !== null && (
        <div className="burst-result">{stressResult}</div>
      )}

      <h3 className="sub-title">事件上报压测（对某个 CEID 循环上报）</h3>
      {!disabled && burstCeid === '' && (
        <p className="hint">还没选事件：上面「CEID」里挑一个才能开始压测。</p>
      )}
      <div className="toolbar">
        <label className="field">
          CEID
          <select
            value={burstCeid}
            onChange={(event) => setBurstCeid(event.target.value)}
          >
            <option value="">选择事件…</option>
            {ceidRows.map((row) => (
              <option key={row.ceid} value={row.ceid}>{row.ceid} · {row.slot}</option>
            ))}
          </select>
        </label>
        <label className="field">
          次数
          <input value={burstCount} onChange={(event) => setBurstCount(event.target.value)} inputMode="numeric" />
        </label>
        <label className="field">
          间隔 ms
          <input value={burstInterval} onChange={(event) => setBurstInterval(event.target.value)} inputMode="numeric" title="0 = 全速" />
        </label>
        <button
          type="button"
          className="primary"
          disabled={disabled || burstRunning || burstCeid === ''}
          onClick={() => void runBurst()}
          title="在服务端循环上报该 CEID（走手动上报路径，不受 events.maxPerSec 限制）"
        >
          {burstRunning ? '压测中…' : '开始压测'}
        </button>
      </div>
    </Panel>
  );
}
