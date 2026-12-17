// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { deviceStatus, deviceStatusHint, DEVICE_STATUS_LABEL } from './deviceStatus';

/**
 * 四态判据的统一口径。
 *
 * <p>设备页头、侧栏设备树、设备清单表三处都用这一套判据：各写一份必然出现
 * "侧栏说在线、表格说离线"。</p>
 *
 * <p>后端新增 {@code DISCONNECTED}（已断链、会话对象还在、可重连）时，
 * 漏掉它会掉到末尾的 {@code 'started'}——界面把"已断链"显示成绿色的"启动中"，
 * 操作员会以为设备还在正常跑。</p>
 */

describe('deviceStatus 四态判据', () => {
  it('没监听端口的一律算停止', () => {
    expect(deviceStatus({ state: 'CLOSED' })).toBe('stopped');
    expect(deviceStatus({ state: 'CLOSING' })).toBe('stopped');
    expect(deviceStatus({ state: 'CREATED' })).toBe('stopped');
    expect(deviceStatus({ state: '' })).toBe('stopped');
    expect(deviceStatus({})).toBe('stopped');
  });

  it('已断链（DISCONNECTED）算停止，不能显示成"启动中"', () => {
    expect(deviceStatus({ state: 'DISCONNECTED' })).toBe('stopped');
    expect(deviceStatus({ state: 'DISCONNECTED', controlState: 'COMMUNICATING' })).toBe('stopped');
    expect(deviceStatus({ state: 'DISCONNECTED', controlState: 'ONLINE' })).toBe('stopped');
  });

  it('端口在监听但没连上算启动', () => {
    expect(deviceStatus({ state: 'OPEN', controlState: 'OFFLINE' })).toBe('started');
    expect(deviceStatus({ state: 'OPENING' })).toBe('started');
  });

  it('连着但设备没上线算离线，在线算在线', () => {
    expect(deviceStatus({ state: 'OPEN', controlState: 'COMMUNICATING' })).toBe('offline');
    expect(deviceStatus({ state: 'OPEN', controlState: 'ONLINE' })).toBe('online');
  });

  it('连上后被下线（hasPeer=true 且 OFFLINE）仍是离线，保留上线入口', () => {
    expect(deviceStatus({ state: 'OPEN', controlState: 'OFFLINE', hasPeer: true })).toBe('offline');
    /* 没连过主机时同样是 OFFLINE，但那是「启动」（等主机连进来），不该给上线按钮 */
    expect(deviceStatus({ state: 'OPEN', controlState: 'OFFLINE', hasPeer: false })).toBe('started');
    expect(deviceStatus({ state: 'OPEN', controlState: 'OFFLINE' })).toBe('started');
  });

  it('四档都有中文名与提示', () => {
    for (const status of ['stopped', 'started', 'offline', 'online'] as const) {
      expect(DEVICE_STATUS_LABEL[status]).not.toBe('');
      expect(deviceStatusHint(status)).not.toBe('');
    }
  });
});
