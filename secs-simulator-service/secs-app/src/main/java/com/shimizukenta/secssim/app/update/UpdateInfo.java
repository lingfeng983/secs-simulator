package com.shimizukenta.secssim.app.update;

import java.util.List;

/**
 * 一次更新检查的快照。
 *
 * @param repo            仓库（{@code owner/name}）
 * @param currentVersion  当前运行版本
 * @param latestVersion   最新发布版本（去掉前导 {@code v}）
 * @param updateAvailable 最新版本是否比当前版本新
 * @param releaseName     发布标题
 * @param releaseUrl      发布页地址
 * @param publishedAt     发布时间（GitHub 原文）
 * @param notes           发布说明正文（GitHub 原文）
 * @param assets          发布产物清单
 * @param checkedAt       检查时刻（epoch 毫秒）
 */
public record UpdateInfo(
        String repo,
        String currentVersion,
        String latestVersion,
        boolean updateAvailable,
        String releaseName,
        String releaseUrl,
        String publishedAt,
        String notes,
        List<ReleaseAsset> assets,
        long checkedAt) {

    /**
     * 固化产物清单。
     */
    public UpdateInfo {
        assets = assets == null ? List.of() : List.copyOf(assets);
    }
}
