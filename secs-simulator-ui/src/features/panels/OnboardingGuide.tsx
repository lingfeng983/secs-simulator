import { useState } from 'react';
import { deviceStatus } from '../../shared/lib/deviceStatus';
import { Term } from '../../shared/ui/Term';
import type { DeviceRow } from './deviceOpsRows';

/**
 * 上手引导：三步跑通一台设备。
 *
 * <p>第一次打开这个工具的人面对的是一张空表和十一个配置子页，不知道从哪下手。
 * 引导只做三件事——建一台演示设备、启动它、让主机连上来——每一步都从当前状态
 * 推出「做到了没有」，做到就自己退场，不留一个需要关掉的常驻面板。</p>
 *
 * <p>「不再提示」记在浏览器本地：换一台机器打开会再出现一次，这是有意的
 * （那台机器上的人可能也是第一次用）。</p>
 */

/** 本地记住「不再提示」的键。 */
const DISMISS_KEY = 'secssim.onboarding.dismissed';

export interface OnboardingGuideProps {
  /** 当前清单里的全部设备行（未筛选）。 */
  rows: readonly DeviceRow[];
  /** 正在执行创建之类的动作：按钮显示等待态。 */
  busy: boolean;
  /** 创建演示设备。 */
  onCreateDemo: () => void;
  /** 按配置启动一台设备。 */
  onStartDevice: (config: string) => void;
  /** 跳转（去主机清单）。 */
  goTo?: (id: string) => void;
}

/** 读「不再提示」；读不到按未关闭处理。 */
function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    /* 隐私模式等场景下本地存储不可用：按未关闭处理，最多再显示一次 */
    return false;
  }
}

export function OnboardingGuide({
  rows,
  busy,
  onCreateDemo,
  onStartDevice,
  goTo,
}: OnboardingGuideProps): JSX.Element | null {
  const [dismissed, setDismissed] = useState(readDismissed);

  if (dismissed) {
    return null;
  }

  const hasDevice = rows.length > 0;
  const started = rows.some((row) => deviceStatus(row) !== 'stopped');
  /* 主机连上后设备是「离线」，还不能上报事件——这一步必须等用户点「上线」到 ONLINE 才完成 */
  const connected = rows.some((row) => deviceStatus(row) === 'online');
  if (hasDevice && started && connected) {
    return null;
  }
  const firstStopped = rows.find(
    (row) => deviceStatus(row) === 'stopped' && (row.config ?? '') !== '',
  );
  const firstOffline = rows.find((row) => deviceStatus(row) === 'offline');
  const linkedButOffline = !connected && firstOffline !== undefined;

  const dismiss = () => {
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* 存不了就只在本次会话里关掉 */
    }
    setDismissed(true);
  };

  return (
    <section className="onboarding" aria-label="上手引导">
      <div className="onboarding-head">
        <h2 className="onboarding-title">三步跑通一台设备</h2>
        <button type="button" className="link" onClick={dismiss}>不再提示</button>
      </div>
      <ol className="onboarding-steps">
        <li className={hasDevice ? 'done' : 'todo'}>
          <span className="onboarding-index" aria-hidden="true">1</span>
          <div className="onboarding-body">
            <p className="onboarding-step-title">创建演示设备</p>
            <p className="onboarding-step-text">
              内置刻蚀与 CVD 两份样例，建好就能看到 <Term name="SVID" /> 在动、
              <Term name="CEID" /> 按片触发。名字与端口自动避开已占用的。
            </p>
            {!hasDevice && (
              <button type="button" className="primary" disabled={busy} onClick={onCreateDemo}>
                创建演示设备
              </button>
            )}
          </div>
        </li>
        <li className={started ? 'done' : 'todo'}>
          <span className="onboarding-index" aria-hidden="true">2</span>
          <div className="onboarding-body">
            <p className="onboarding-step-title">启动设备</p>
            <p className="onboarding-step-text">
              启动后设备开始监听端口，等主机连上来。清单里状态从「未启动」变成「监听中」。
            </p>
            {!started && firstStopped !== undefined && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => onStartDevice(firstStopped.config ?? '')}
              >
                启动 {firstStopped.device}
              </button>
            )}
          </div>
        </li>
        <li className={connected ? 'done' : 'todo'}>
          <span className="onboarding-index" aria-hidden="true">3</span>
          <div className="onboarding-body">
            <p className="onboarding-step-title">{linkedButOffline ? '让设备上线' : '让主机连上来'}</p>
            <p className="onboarding-step-text">
              {linkedButOffline
                ? '主机已经连上设备，当前设备状态是「离线」（离线时不能上报事件）。点下方按钮进入设备页点「上线」，状态变成「在线」后本引导即完成。'
                : '在「主机清单」里新建一台主机，端口填这台设备的端口，连接后设备变成「离线」，再点「上线」就能正常上报事件。'}
            </p>
            {!connected && goTo !== undefined && (
              linkedButOffline
                ? <button type="button" className="primary" onClick={() => goTo(`device-open:${firstOffline.id}`)}>去上线</button>
                : <button type="button" onClick={() => goTo('hosts')}>去主机清单</button>
            )}
          </div>
        </li>
      </ol>
    </section>
  );
}
