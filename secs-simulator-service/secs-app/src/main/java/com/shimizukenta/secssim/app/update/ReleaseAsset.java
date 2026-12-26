package com.shimizukenta.secssim.app.update;

/**
 * GitHub Release 里的一个下载产物。
 *
 * @param name     文件名（如 {@code SECS.Simulator_3.7.1_x64-setup.exe}）
 * @param platform 适用平台：{@code windows} / {@code linux} / {@code macos} / {@code other}
 * @param url      下载地址（GitHub 的 browser_download_url）
 * @param size     字节数；取不到时为 0
 */
public record ReleaseAsset(String name, String platform, String url, long size) {
}
