package com.shimizukenta.secssim.app.update;

import java.io.IOException;

/**
 * 读取最新发布信息的出口。
 *
 * <p>抽成接口是为了让 {@link UpdateChecker} 的版本比较、缓存与失败语义
 * 可以在没有网络的情况下完整测试；生产实现是 {@link GitHubReleaseFetcher}。</p>
 */
@FunctionalInterface
public interface ReleaseFetcher {

    /**
     * 读取指定仓库的最新 Release JSON（GitHub REST API 的 {@code /releases/latest} 形状）。
     *
     * @param repo 仓库（{@code owner/name}）
     * @return JSON 原文
     * @throws IOException 网络失败、非 200 响应或响应异常
     */
    String fetchLatestRelease(String repo) throws IOException;
}
