package com.shimizukenta.secssim.app.update;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.Locale;

/**
 * 从 GitHub REST API 读取仓库发布信息并下载产物（匿名访问，仓库公开）。
 *
 * <p>只读固定形状的 JSON，不依赖 GitHub SDK。查询类请求的超时收紧到连接 5 秒、
 * 整请求 10 秒：更新检查是界面上的轻量动作，GitHub 慢或不可达时应尽快回错，
 * 而不是把请求线程占住。下载另设 5 分钟超时——安装包几十上百兆，
 * 按查询的超时收口只会下到一半就断。</p>
 */
public final class GitHubReleaseFetcher implements ReleaseFetcher {

    /** GitHub API 根地址；测试或镜像可用系统属性覆盖。 */
    public static final String DEFAULT_API_BASE = "https://api.github.com";

    /** 响应正文上限：发布说明再长也不该超过 2 MiB，超出视为异常。 */
    private static final int MAX_BODY_CHARS = 2 * 1024 * 1024;

    /** 下载单个产物的超时。 */
    private static final Duration DOWNLOAD_TIMEOUT = Duration.ofMinutes(5);

    /** 读盘缓冲。 */
    private static final int BUFFER_BYTES = 64 * 1024;

    private final String apiBase;
    private final String apiBaseHost;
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
        this.apiBaseHost = hostOf(this.apiBase);
        this.requestTimeout = requestTimeout;
        this.client = HttpClient.newBuilder()
                .connectTimeout(connectTimeout)
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
    }

    @Override
    public String fetchLatestRelease(String repo) throws IOException {
        return get(this.apiBase + "/repos/" + repo + "/releases/latest");
    }

    @Override
    public String fetchReleases(String repo) throws IOException {
        return get(this.apiBase + "/repos/" + repo + "/releases?per_page=20");
    }

    @Override
    public Downloaded download(String url, Path target, long maxBytes) throws IOException {
        URI uri;
        try {
            uri = URI.create(url);
        } catch (IllegalArgumentException e) {
            throw new IOException("下载地址不合法", e);
        }
        String host = uri.getHost();
        boolean own = host != null && host.equalsIgnoreCase(this.apiBaseHost);
        if (host == null || !(own || isGitHubHost(host))
                || !(own || "https".equalsIgnoreCase(uri.getScheme()))) {
            /* 只从 GitHub（或显式配置的更新源）下载，且除了本机镜像外一律 HTTPS：
               安装包是要拿去执行的，来源不能被一个被篡改的发布页带着跑。 */
            throw new IOException("只从 GitHub 的 HTTPS 地址下载产物");
        }

        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(uri)
                    .timeout(DOWNLOAD_TIMEOUT)
                    .header("User-Agent", "secs-simulator")
                    .GET()
                    .build();
        } catch (IllegalArgumentException e) {
            throw new IOException("下载地址不合法", e);
        }

        HttpResponse<InputStream> response;
        try {
            response = this.client.send(request, HttpResponse.BodyHandlers.ofInputStream());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("下载产物被中断", e);
        }
        int status = response.statusCode();
        if (status != 200) {
            response.body().close();
            throw new IOException("下载失败（HTTP " + status + "）");
        }

        Path parent = target.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Path temp = target.resolveSibling(target.getFileName().toString() + ".part");
        MessageDigest digest = sha256();
        long written = 0L;
        try (InputStream in = response.body(); OutputStream out = Files.newOutputStream(temp)) {
            byte[] buffer = new byte[BUFFER_BYTES];
            int read;
            while ((read = in.read(buffer)) > 0) {
                written += read;
                if (maxBytes > 0L && written > maxBytes) {
                    throw new IOException("产物超过大小上限（" + maxBytes + " 字节）");
                }
                digest.update(buffer, 0, read);
                out.write(buffer, 0, read);
            }
        } catch (IOException e) {
            Files.deleteIfExists(temp);
            throw e;
        }
        Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
        return new Downloaded(written, HexFormat.of().formatHex(digest.digest()));
    }

    /** 读一段 JSON 文本；状态码不对时把原因说成人话。 */
    private String get(String target) throws IOException {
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

    /** 下载地址的域名白名单：GitHub 自己的域名与它重定向到的对象存储。 */
    private static boolean isGitHubHost(String host) {
        String lower = host.toLowerCase(Locale.ROOT);
        return lower.equals("github.com")
                || lower.endsWith(".github.com")
                || lower.equals("githubusercontent.com")
                || lower.endsWith(".githubusercontent.com");
    }

    private static String hostOf(String url) {
        try {
            String host = URI.create(url).getHost();
            return host == null ? "" : host;
        } catch (IllegalArgumentException e) {
            /* 更新源地址本身不合法：host 留空，下载时会因为不在白名单里被拒 */
            return "";
        }
    }

    private static MessageDigest sha256() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            /* 每个 JDK 都带 SHA-256；真没有也只能拒绝下载，不能跳过校验值 */
            throw new IOException("当前运行环境没有 SHA-256，无法校验下载内容", e);
        }
    }
}
