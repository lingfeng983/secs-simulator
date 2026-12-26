import type { MouseEvent } from 'react';
import type { UpdateAsset, UpdateStatus } from '../../api';
import { Modal } from '../../shared/ui/Modal';
import { Icon } from '../../shared/ui/Icon';
import { inDesktopShell, openExternal } from '../../shared/lib/tauri';

export interface UpdateModalProps {
  open: boolean;
  /** 最近一次成功的检查结果；还没查到过时为 null。 */
  status: UpdateStatus | null;
  checking: boolean;
  /** 最近一次检查失败的原因；成功时为空串。 */
  error: string;
  /** 后端当前版本：检查结果还没回来时先顶上。 */
  currentVersion: string;
  onCheck: () => void;
  onClose: () => void;
}

const PLATFORM_LABEL: Readonly<Record<string, string>> = {
  windows: 'Windows 安装包',
  linux: 'Linux 服务端包',
  macos: 'macOS 安装包',
  other: '其他文件',
};

/**
 * 按浏览器 UA 猜当前平台，用于把对应安装包排到最前面。
 *
 * <p>只影响排序与「当前平台」标记，不隐藏其他平台的下载项：
 * 用 Windows 浏览器连远程 Linux 服务端时，两种包都可能用得上。</p>
 */
export function detectPlatform(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  if (ua.includes('windows')) {
    return 'windows';
  }
  if (ua.includes('mac os') || ua.includes('macintosh')) {
    return 'macos';
  }
  if (ua.includes('linux') || ua.includes('x11')) {
    return 'linux';
  }
  return '';
}

/** 当前平台的产物排前面，其余保持 GitHub 返回的顺序。 */
export function sortAssets(assets: readonly UpdateAsset[], platform: string): UpdateAsset[] {
  if (platform === '') {
    return [...assets];
  }
  return [...assets].sort(
    (left, right) => Number(right.platform === platform) - Number(left.platform === platform),
  );
}

/** 字节数 → 人类可读大小；取不到大小时返回空串。 */
export function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 检查时刻 → 本地时间（YYYY-MM-DD HH:mm）。 */
export function formatCheckedAt(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} `
    + `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 桌面壳里把外链交给系统浏览器，避免 webview 被导航走。 */
function openInShell(event: MouseEvent<HTMLAnchorElement>, url: string): void {
  if (inDesktopShell) {
    event.preventDefault();
    openExternal(url);
  }
}

/**
 * 更新弹窗：显示当前/最新版本、更新说明与 GitHub 下载入口。
 *
 * <p>只提示不代装：下载按钮指向 GitHub Release 产物，由用户决定何时安装。</p>
 */
export function UpdateModal({
  open,
  status,
  checking,
  error,
  currentVersion,
  onCheck,
  onClose,
}: UpdateModalProps): JSX.Element | null {
  const platform = detectPlatform(typeof navigator === 'undefined' ? '' : navigator.userAgent);
  const currentLabel = currentVersion !== ''
    ? currentVersion
    : (status !== null && status.currentVersion !== '' ? status.currentVersion : '未知');
  const latestLabel = status === null ? '' : status.latestVersion;
  const orderedAssets = status === null ? [] : sortAssets(status.assets, platform);
  const publishedDate = status === null ? '' : status.publishedAt.slice(0, 10);

  return (
    <Modal
      open={open}
      title="检查更新"
      hint="更新来自 GitHub Releases：这里只检查并提示，安装包由你下载后按原有方式安装。"
      width="min(620px, 94vw)"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onCheck} disabled={checking}>
            {checking ? '正在检查…' : '重新检查'}
          </button>
          <button type="button" className="primary" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="update-modal">
        <div className="update-versions">
          <span>当前版本 <strong>{currentLabel}</strong></span>
          {latestLabel !== '' && (
            <span>最新版本 <strong>{latestLabel}</strong></span>
          )}
        </div>

        {checking && (
          <p className="hint" role="status">正在检查更新…</p>
        )}

        {error !== '' && (
          <p className="update-error" role="alert">检查更新失败：{error}</p>
        )}

        {status === null && !checking && error === '' && (
          <p className="hint">还没有检查结果，点「重新检查」获取最新版本。</p>
        )}

        {status !== null && status.updateAvailable && (
          <>
            <div className="update-banner">
              <Icon name="download" size={16} />
              <div>
                <strong>发现新版本 {status.latestVersion}</strong>
                <span>下载对应平台的安装包后按原有方式安装或替换；安装前请先保存正在编辑的配置。</span>
              </div>
            </div>

            {(status.releaseName !== '' || publishedDate !== '') && (
              <p className="update-release">
                {status.releaseName}
                {status.releaseName !== '' && publishedDate !== '' ? ' · ' : ''}
                {publishedDate !== '' ? `发布于 ${publishedDate}` : ''}
              </p>
            )}

            {status.notes.trim() !== '' && (
              <section className="update-notes">
                <h3>更新说明</h3>
                <pre>{status.notes}</pre>
              </section>
            )}

            <section className="update-downloads">
              <h3>下载</h3>
              {orderedAssets.length > 0 ? (
                <ul className="update-asset-list">
                  {orderedAssets.map((asset) => {
                    const recommended = platform !== '' && asset.platform === platform;
                    const meta = [
                      PLATFORM_LABEL[asset.platform] ?? PLATFORM_LABEL.other,
                      formatAssetSize(asset.size),
                    ].filter((part) => part !== '').join(' · ');
                    return (
                      <li key={asset.url}>
                        <a
                          className={`update-asset${recommended ? ' recommended' : ''}`}
                          href={asset.url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(event) => openInShell(event, asset.url)}
                        >
                          <Icon name="download" size={14} />
                          <span className="update-asset-name">{asset.name}</span>
                          <span className="update-asset-meta">{meta}</span>
                          {recommended && <span className="update-asset-tag">当前平台</span>}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="hint">这个版本没有附可下载的安装包，请到发布页查看。</p>
              )}
            </section>
          </>
        )}

        {status !== null && !status.updateAvailable && (
          <p className="update-latest">当前已是最新版本。</p>
        )}

        {status !== null && status.releaseUrl !== '' && (
          <div className="update-links">
            <a
              href={status.releaseUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => openInShell(event, status.releaseUrl)}
            >
              在 GitHub 查看发布页
            </a>
            {status.checkedAt > 0 && (
              <span>上次检查：{formatCheckedAt(status.checkedAt)}</span>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
