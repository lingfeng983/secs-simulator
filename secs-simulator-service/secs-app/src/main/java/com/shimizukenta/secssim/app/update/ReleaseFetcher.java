package com.shimizukenta.secssim.app.update;

import java.io.IOException;
import java.nio.file.Path;

/**
 * 读取最新发布信息与产物的出口。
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

    /**
     * 读取指定仓库的发布列表 JSON（GitHub REST API 的 {@code /releases} 形状，JSON 数组）。
     *
     * <p>用于拼「从当前版本到最新版之间都改了什么」。</p>
     *
     * @param repo 仓库（{@code owner/name}）
     * @return JSON 原文
     * @throws IOException 网络失败、非 200 响应或响应异常
     */
    default String fetchReleases(String repo) throws IOException {
        throw new IOException("当前的发布信息读取器不支持读取发布列表");
    }

    /**
     * 下载产物到指定文件。
     *
     * <p>先写临时文件再原子替换目标：下载中途失败不会留下一个"看起来下完了"的半个包。</p>
     *
     * @param url      下载地址（实现要自己校验主机与协议）
     * @param target   目标文件
     * @param maxBytes 大小上限（字节）；{@code <= 0} 表示不限制
     * @return 实际写入的大小与内容的 SHA-256
     * @throws IOException 网络失败、非 200 响应、超限或写盘失败
     */
    default Downloaded download(String url, Path target, long maxBytes) throws IOException {
        throw new IOException("当前的发布信息读取器不支持下载产物");
    }

    /**
     * 一次下载的结果。
     *
     * @param size   实际写入的字节数
     * @param sha256 内容的 SHA-256（小写十六进制）
     */
    record Downloaded(long size, String sha256) {
    }
}
