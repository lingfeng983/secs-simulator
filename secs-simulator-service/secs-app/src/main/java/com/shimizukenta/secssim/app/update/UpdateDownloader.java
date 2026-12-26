package com.shimizukenta.secssim.app.update;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Pattern;

/**
 * 把最新发布里的安装包下载到工作目录（桌面端一键安装的第一步）。
 *
 * <p>只下载，不安装：装不装、什么时候装由用户点，启动安装程序的是桌面壳
 * （见 ADR-0024）。因此这里把能做的检查都做在前面——只接受这次发布里的产物、
 * 只接受 Windows 安装包、文件名里不许有目录或命令行花活、大小与发布页对得上、
 * 顺带算出内容的 SHA-256 交给界面显示。</p>
 *
 * <p>没有签名校验：发布页与产物都在 GitHub 上，HTTPS + 主机白名单 +
 * "必须是这次发布里的文件" 就是当前能给出的全部保证。这一点在 ADR-0024 里写明，
 * 不靠代码里的注释假装它更安全。</p>
 */
public final class UpdateDownloader {

    /** 单个产物的大小上限：安装包再大也不该超过 300 MiB。 */
    public static final long MAX_ASSET_BYTES = 300L * 1024L * 1024L;

    /** 产物文件名只允许字母数字、点、下划线、连字符：不带目录、不带空格、不带引号。 */
    private static final Pattern SAFE_NAME = Pattern.compile("[A-Za-z0-9._-]{1,120}");

    private UpdateDownloader() {
        /* 纯静态工具 */
    }

    /**
     * 一次下载的结果。
     *
     * @param name   产物文件名
     * @param path   落盘位置
     * @param size   实际字节数
     * @param sha256 内容的 SHA-256（小写十六进制）
     */
    public record Result(String name, Path path, long size, String sha256) {
    }

    /**
     * 下载指定产物。
     *
     * @param fetcher   发布信息读取器（同时负责下载）
     * @param info      最近一次检查到的发布快照
     * @param assetName 产物文件名（必须是这次发布里的 Windows 安装包）
     * @param workDir   工作目录（下载到它下面的 {@code updates/}）
     * @return 下载结果
     * @throws IOException 名字不合法、产物不在这次发布里、不是 Windows 安装包、
     *                     网络或写盘失败、大小与发布页不一致
     */
    public static Result download(ReleaseFetcher fetcher, UpdateInfo info, String assetName, Path workDir)
            throws IOException {
        String wanted = assetName == null ? "" : assetName.trim();
        if (!SAFE_NAME.matcher(wanted).matches() || wanted.startsWith(".")) {
            throw new IOException("产物名不合法: " + wanted);
        }
        ReleaseAsset asset = info.assets().stream()
                .filter(item -> item.name().equals(wanted))
                .findFirst()
                .orElseThrow(() -> new IOException("这次发布里没有这个产物: " + wanted));
        if (!"windows".equals(asset.platform())) {
            throw new IOException("一键安装只支持 Windows 安装包");
        }

        Path directory = workDir.resolve("updates");
        Files.createDirectories(directory);
        Path target = directory.resolve(wanted);
        ReleaseFetcher.Downloaded downloaded = fetcher.download(asset.url(), target, MAX_ASSET_BYTES);
        if (asset.size() > 0L && downloaded.size() != asset.size()) {
            /* 大小对不上说明拿到的不是发布页上那个文件：删掉，绝不留给用户去点 */
            Files.deleteIfExists(target);
            throw new IOException("下载的大小与发布页不一致（"
                    + downloaded.size() + " 字节 ≠ " + asset.size() + " 字节）");
        }
        return new Result(wanted, target.toAbsolutePath(), downloaded.size(), downloaded.sha256());
    }

    /** 把一次下载结果写成界面要的 JSON。 */
    public static String toJson(Result result) {
        return "{\"ok\":true"
                + ",\"name\":" + quote(result.name())
                + ",\"path\":" + quote(result.path().toString())
                + ",\"size\":" + result.size()
                + ",\"sha256\":" + quote(result.sha256())
                + "}";
    }

    private static String quote(String value) {
        StringBuilder sb = new StringBuilder(value.length() + 2);
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.append('"').toString();
    }

    /** 下载失败时给界面的 JSON。 */
    public static String errorJson(String message) {
        return "{\"ok\":false,\"error\":\"update-download-failed\",\"message\":" + quote(message) + "}";
    }
}
