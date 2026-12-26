import { useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import type { ApiClient, UpdateAsset, UpdateDownloadResult, UpdateStatus } from '../../api';
import { Modal } from '../../shared/ui/Modal';
import { Icon } from '../../shared/ui/Icon';
import { inDesktopShell, installUpdate, openExternal } from '../../shared/lib/tauri';

export interface UpdateModalProps {
  open: boolean;
  /** 最近一次成功的检查结果；还没查到过时为 null。 */
  status: UpdateStatus | null;
  checking: boolean;
  /** 最近一次检查失败的原因；成功时为空串。 */
  error: string;
  /** 后端当前版本：检查结果还没回来时先顶上。 */
  currentVersion: string;
  /** 后端客户端：桌面版一键下载安装要用；浏览器环境可为空。 */
  client?: ApiClient | null;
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
 * 更新弹窗：当前/最新版本、更新说明、版本差异摘要、下载入口，桌面版还有一键安装。
 *
 * <p>下载入口始终指向 GitHub Release 产物，由用户自己下载安装；桌面版多一条路：
 * 让后端把安装包下到工作目录，再由用户点「启动安装程序并退出」——壳会复核路径
 * 才启动（ADR-0024）。两条路都不自动安装：装不装、什么时候装是用户的事。</p>
 */
export function UpdateModal({
  open,
  status,
  checking,
  error,
  currentVersion,
  client,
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
  const changes = status === null ? [] : (status.changes ?? []);
  const windowsAsset = orderedAssets.find((asset) => asset.platform === 'windows');
  const canInstall = inDesktopShell
    && client !== null && client !== undefined
    && windowsAsset !== undefined;

  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState<UpdateDownloadResult | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [launching, setLaunching] = useState(false);

  /* 换一次检查结果（或重开弹窗）就把上一次的下载状态清掉：版本都变了，
     旧安装包不该还摆在那儿等人点。 */
  useEffect(() => {
    setDownloaded(null);
    setDownloadError('');
    setDownloading(false);
    setLaunching(false);
  }, [open, status]);

  const download = async (): Promise<void> => {
    if (client === null || client === undefined || windowsAsset === undefined) {
      return;
    }
    setDownloading(true);
    setDownloadError('');
    try {
      setDownloaded(await client.downloadUpdateAsset(windowsAsset.name));
    } catch (cause) {
      setDownloadError((cause as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  const launch = async (): Promise<void> => {
    if (downloaded === null) {
      return;
    }
    setLaunching(true);
    try {
      await installUpdate(downloaded.path);
      /* 成功的话应用已经退出，走不到这里 */
    } catch (cause) {
      setLaunching(false);
      setDownloadError((cause as Error).message);
    }
  };

  return (
    <Modal
      open={open}
      title="检查更新"
      hint="更新来自 GitHub Releases：可以自己下载安装包，桌面版还能直接下载并启动安装程序。"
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

            {changes.length > 0 && (
              <section className="update-changes">
                <h3>从 {currentLabel} 到 {status.latestVersion} 之间的更新</h3>
                <ul className="update-change-list">
                  {changes.map((change) => (
                    <li key={change.version}>
                      <details>
                        <summary>
                          <span className="update-change-version">{change.version}</span>
                          {change.name !== '' && change.name !== change.version && (
                            <span className="update-change-name">{change.name}</span>
                          )}
                          {change.publishedAt !== '' && (
                            <span className="update-change-date">{change.publishedAt.slice(0, 10)}</span>
                          )}
                        </summary>
                        {change.notes.trim() !== ''
                          ? <pre>{change.notes}</pre>
                          : <p className="hint">这一版没有写说明。</p>}
                      </details>
                    </li>
                  ))}
                </ul>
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

            {canInstall && (
              <section className="update-install">
                <h3>一键安装</h3>
                {downloaded === null ? (
                  <>
                    <p className="hint">
                      先把安装包下载到本机；下载完由你点「启动安装程序」，向导里再确认安装位置与选项。
                      安装前请先保存正在编辑的配置。
                    </p>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void download()}
                      disabled={downloading}
                    >
                      {downloading ? '正在下载安装包…' : '下载安装包'}
                    </button>
                  </>
                ) : (
                  <>
                    <p className="hint">
                      安装包已下载（{formatAssetSize(downloaded.size)}），
                      校验值 {downloaded.sha256.slice(0, 12)}…；核对无误后点下面的按钮。
                    </p>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void launch()}
                      disabled={launching}
                    >
                      {launching ? '正在启动安装程序…' : '启动安装程序并退出'}
                    </button>
                    <p className="hint">启动后当前应用会关闭；回退办法是重新下载并安装之前的版本。</p>
                  </>
                )}
                {downloadError !== '' && (
                  <p className="update-error" role="alert">下载失败：{downloadError}</p>
                )}
              </section>
            )}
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
