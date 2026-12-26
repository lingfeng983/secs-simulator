package com.shimizukenta.secssim.app.update;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/**
 * 从 GitHub REST API 读取仓库最新 Release（匿名访问，仓库公开）。
 *
 * <p>只读一个固定形状的 JSON，不依赖 GitHub SDK。超时收紧到连接 5 秒、
 * 整请求 10 秒：更新检查是界面上的轻量动作，GitHub 慢或不可达时应尽快回错，
 * 而不是把请求线程占住。</p>
 */
public final class GitHubReleaseFetcher implements ReleaseFetcher {

    /** GitHub API 根地址；测试或镜像可用系统属性覆盖。 */
    public static final String DEFAULT_API_BASE = "https://api.github.com";

    /** 响应正文上限：发布说明再长也不该超过 2 MiB，超出视为异常。 */
    private static final int MAX_BODY_CHARS = 2 * 1024 * 1024;

    private final String apiBase;
    private final HttpClient client;
    private final Duration requestTimeout;

    /**
     * 使用默认超时创建。
     *
     * @param apiBase API 根地址；空串用 {@link #DEFAULT_API_BASE}
     */
    public GitHubReleaseFetcher(String apiBase) {
        this(apiBase, Duration.ofSeconds(5), Duration.ofSeconds(10));
    }

    /**
     * 指定超时创建（测试用）。
     *
     * @param apiBase        API 根地址
     * @param connectTimeout 连接超时
     * @param requestTimeout 整请求超时
     */
    GitHubReleaseFetcher(String apiBase, Duration connectTimeout, Duration requestTimeout) {
        String base = apiBase == null || apiBase.isBlank() ? DEFAULT_API_BASE : apiBase.trim();
        this.apiBase = base.endsWith("/") ? base.substring(0, base.length() - 1) : base;
        this.requestTimeout = requestTimeout;
        this.client = HttpClient.newBuilder()
                .connectTimeout(connectTimeout)
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
    }

    @Override
    public String fetchLatestRelease(String repo) throws IOException {
        String target = this.apiBase + "/repos/" + repo + "/releases/latest";
        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(URI.create(target))
                    .timeout(this.requestTimeout)
                    .header("Accept", "application/vnd.github+json")
                    .header("User-Agent", "secs-simulator")
                    .header("X-GitHub-Api-Version", "2022-11-28")
                    .GET()
                    .build();
        } catch (IllegalArgumentException e) {
            throw new IOException("更新地址不合法: " + target, e);
        }

        HttpResponse<String> response;
        try {
            response = this.client.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("读取 GitHub 发布信息被中断", e);
        }

        int status = response.statusCode();
        if (status == 404) {
            throw new IOException("仓库里还没有已发布的版本");
        }
        if (status == 403 || status == 429) {
            throw new IOException("GitHub 访问受限（" + status + "），可能触发了匿名访问频率限制，请稍后再试");
        }
        if (status != 200) {
            throw new IOException("GitHub 返回了异常状态 " + status);
        }
        String body = response.body();
        if (body == null || body.isBlank()) {
            throw new IOException("GitHub 返回了空的发布信息");
        }
        if (body.length() > MAX_BODY_CHARS) {
            throw new IOException("GitHub 返回的发布信息过大");
        }
        return body;
    }
}
