// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateAsset, UpdateStatus } from '../../api';
import { cleanupComponents, renderComponent } from '../../test/renderComponent';
import {
  UpdateModal,
  detectPlatform,
  formatAssetSize,
  formatCheckedAt,
  sortAssets,
} from './UpdateModal';

/** 更新弹窗：版本对比、更新说明、平台排序与手动检查入口。 */

const ASSETS: UpdateAsset[] = [
  {
    name: 'secs-sim-3.8.0-linux-x64.tar.gz',
    platform: 'linux',
    url: 'https://github.com/lingfeng983/secs-simulator/releases/download/v3.8.0/secs-sim-3.8.0-linux-x64.tar.gz',
    size: 52428800,
  },
  {
    name: 'SECS.Simulator_3.8.0_x64-setup.exe',
    platform: 'windows',
    url: 'https://github.com/lingfeng983/secs-simulator/releases/download/v3.8.0/SECS.Simulator_3.8.0_x64-setup.exe',
    size: 73400320,
  },
];

const UPDATE_STATUS: UpdateStatus = {
  ok: true,
  source: 'github',
  repo: 'lingfeng983/secs-simulator',
  currentVersion: '3.7.1',
  latestVersion: '3.8.0',
  updateAvailable: true,
  releaseName: 'SECS Simulator 3.8.0',
  releaseUrl: 'https://github.com/lingfeng983/secs-simulator/releases/tag/v3.8.0',
  publishedAt: '2026-12-26T08:00:00Z',
  notes: '## 新功能\n- 远程更新检查',
  assets: ASSETS,
  changes: [],
  checkedAt: 1798252014000,
};

afterEach(() => {
  cleanupComponents();
  vi.restoreAllMocks();
});

describe('UpdateModal 辅助函数', () => {
  it('detectPlatform 按 UA 识别三个平台', () => {
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('macos');
    expect(detectPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(detectPlatform('curl/8.0')).toBe('');
  });

  it('sortAssets 把当前平台的产物排到前面且不丢其他平台', () => {
    const ordered = sortAssets(ASSETS, 'windows');
    expect(ordered.map((asset) => asset.platform)).toEqual(['windows', 'linux']);
    expect(sortAssets(ASSETS, '')).toEqual(ASSETS);
  });

  it('formatAssetSize 输出可读大小，未知大小返回空串', () => {
    expect(formatAssetSize(73400320)).toBe('70.0 MB');
    expect(formatAssetSize(2048)).toBe('2 KB');
    expect(formatAssetSize(512)).toBe('512 B');
    expect(formatAssetSize(0)).toBe('');
    expect(formatAssetSize(Number.NaN)).toBe('');
  });

  it('formatCheckedAt 输出本地时间', () => {
    expect(formatCheckedAt(new Date(2026, 11, 26, 8, 5).getTime())).toBe('2026-12-26 08:05');
  });
});

describe('UpdateModal', () => {
  function mount(props: Partial<Parameters<typeof UpdateModal>[0]> = {}) {
    const onCheck = vi.fn();
    const onClose = vi.fn();
    const view = renderComponent(
      <UpdateModal
        open
        status={UPDATE_STATUS}
        checking={false}
        error=""
        currentVersion="3.7.1"
        onCheck={onCheck}
        onClose={onClose}
        {...props}
      />,
    );
    return { view, onCheck, onClose };
  }

  it('发现新版本时展示版本、更新说明与下载入口', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const { view } = mount();

    expect(view.getByRole('dialog', { name: '检查更新' })).toBeTruthy();
    expect(view.baseElement.textContent).toContain('当前版本');
    expect(view.baseElement.textContent).toContain('3.7.1');
    expect(view.baseElement.textContent).toContain('发现新版本 3.8.0');
    expect(view.baseElement.textContent).toContain('远程更新检查');
    expect(view.baseElement.textContent).toContain('发布于 2026-12-26');

    const links = view.baseElement.querySelectorAll<HTMLAnchorElement>('a.update-asset');
    expect(links).toHaveLength(2);
    /* Windows UA：Windows 安装包排第一并标「当前平台」 */
    expect(links[0]?.getAttribute('href')).toContain('setup.exe');
    expect(links[0]?.textContent).toContain('当前平台');
    expect(links[1]?.getAttribute('href')).toContain('.tar.gz');
    expect(links[1]?.textContent).not.toContain('当前平台');
    expect(view.baseElement.textContent).toContain('70.0 MB');

    const releaseLink = view.baseElement.querySelector<HTMLAnchorElement>('.update-links a');
    expect(releaseLink?.getAttribute('href')).toBe(UPDATE_STATUS.releaseUrl);
    view.unmount();
  });

  it('已是最新版本时不展示下载列表', () => {
    const { view } = mount({
      status: { ...UPDATE_STATUS, updateAvailable: false, latestVersion: '3.7.1' },
    });

    expect(view.baseElement.textContent).toContain('当前已是最新版本');
    expect(view.baseElement.querySelectorAll('a.update-asset')).toHaveLength(0);
    expect(view.baseElement.textContent).not.toContain('发现新版本');
    view.unmount();
  });

  it('检查失败时展示原因，版本号回退到后端当前版本', () => {
    const { view } = mount({ status: null, error: '502 GitHub 访问受限（403）' });

    expect(view.getByRole('alert').textContent).toContain('检查更新失败');
    expect(view.getByRole('alert').textContent).toContain('访问受限');
    expect(view.baseElement.textContent).toContain('3.7.1');
    view.unmount();
  });

  it('检查中禁用重查按钮并给出状态提示', () => {
    const { view, onCheck } = mount({ checking: true });

    const button = view.getByRole('button', { name: '正在检查…' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByRole('status').textContent).toContain('正在检查更新');
    fireEvent.click(button);
    expect(onCheck).not.toHaveBeenCalled();
    view.unmount();
  });

  it('点「重新检查」与「关闭」分别回调', () => {
    const { view, onCheck, onClose } = mount();

    fireEvent.click(view.getByRole('button', { name: '重新检查' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByText('关闭'));
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('还没有结果且未在检查时提示先检查', () => {
    const { view } = mount({ status: null });

    expect(view.baseElement.textContent).toContain('还没有检查结果');
    view.unmount();
  });

  it('关闭时不渲染对话框', () => {
    const { view } = mount({ open: false });

    expect(view.queryByRole('dialog')).toBeNull();
    view.unmount();
  });

  it('落后多个版本时列出中间的每一版及其说明', () => {
    const { view } = mount({
      status: {
        ...UPDATE_STATUS,
        changes: [
          { version: '3.7.2', name: '3.7.2', publishedAt: '2026-12-20T00:00:00Z', notes: '修了一处连接问题' },
          { version: '3.7.3', name: '', publishedAt: '', notes: '' },
        ],
      },
    });

    expect(view.baseElement.textContent).toContain('从 3.7.1 到 3.8.0 之间的更新');
    expect(view.baseElement.textContent).toContain('3.7.2');
    expect(view.baseElement.textContent).toContain('修了一处连接问题');
    expect(view.baseElement.textContent).toContain('这一版没有写说明');
    view.unmount();
  });

  it('浏览器环境不给一键安装入口：安装程序只能由桌面版启动', () => {
    const { view } = mount();

    expect(view.baseElement.textContent).not.toContain('一键安装');
    expect(view.queryByRole('button', { name: '下载安装包' })).toBeNull();
    view.unmount();
  });
});
