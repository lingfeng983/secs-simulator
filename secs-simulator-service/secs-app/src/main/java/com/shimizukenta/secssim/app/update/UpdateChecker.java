package com.shimizukenta.secssim.app.update;

import java.io.IOException;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;

/**
 * 远程更新检查：读取 GitHub 最新 Release，与当前版本比较。
 *
 * <p>只做"检查 + 提示下载"，不下载也不安装：产物由用户从 GitHub Release 自行获取。
 * 成功结果缓存 10 分钟，避免界面刷新与多窗口把匿名 API 配额（60 次/小时）打满；
 * {@code force=true} 绕过缓存。失败不缓存，下一次请求仍会重试。</p>
 */
public final class UpdateChecker {

    /** 默认仓库（GitHub owner/name）。 */
    public static final String DEFAULT_REPO = "lingfeng983/secs-simulator";

    /** 成功结果缓存时长（毫秒）。 */
    static final long CACHE_TTL_MS = 10L * 60L * 1000L;

    private final String repo;
    private final String currentVersion;
    private final ReleaseFetcher fetcher;
    private final Clock clock;

    private Cached cached;

    /**
     * 使用系统时钟创建。
     *
     * @param repo           仓库（{@code owner/name}）；空串用 {@link #DEFAULT_REPO}
     * @param currentVersion 当前版本
     * @param fetcher        发布信息读取器
     */
    public UpdateChecker(String repo, String currentVersion, ReleaseFetcher fetcher) {
        this(repo, currentVersion, fetcher, Clock.systemUTC());
    }

    UpdateChecker(String repo, String currentVersion, ReleaseFetcher fetcher, Clock clock) {
        this.repo = repo == null || repo.isBlank() ? DEFAULT_REPO : repo.trim();
        this.currentVersion = currentVersion == null ? "" : currentVersion.trim();
        this.fetcher = fetcher;
        this.clock = clock;
    }

    /**
     * 检查更新。
     *
     * @param force 是否跳过缓存强制刷新
     * @return 状态码 + JSON 正文（成功 200，失败 502）
     */
    public synchronized UpdateCheckOutcome check(boolean force) {
        long now = this.clock.millis();
        if (!force && this.cached != null && now < this.cached.expiresAt()) {
            return this.cached.outcome();
        }
        try {
            String json = this.fetcher.fetchLatestRelease(this.repo);
            UpdateInfo info = parse(json, this.repo, this.currentVersion, now);
            UpdateCheckOutcome outcome = new UpdateCheckOutcome(200, toJson(info));
            this.cached = new Cached(outcome, now + CACHE_TTL_MS);
            return outcome;
        } catch (IOException | RuntimeException e) {
            String message = e.getMessage();
            if (message == null || message.isBlank()) {
                message = "无法从 GitHub 读取发布信息";
            }
            return errorOutcome(message);
        }
    }

    /**
     * 解析 GitHub {@code /releases/latest} 响应。
     *
     * @param json           JSON 原文
     * @param repo           仓库
     * @param currentVersion 当前版本
     * @param now            检查时刻
     * @return 更新快照
     * @throws IllegalArgumentException 响应缺少版本号或不是对象
     */
    static UpdateInfo parse(String json, String repo, String currentVersion, long now) {
        JsonHub root = JsonHub.fromJson(json);
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("GitHub 返回的发布信息格式不对");
        }
        String tag = text(root, "tag_name");
        if (tag.isEmpty()) {
            throw new IllegalArgumentException("GitHub 发布信息里没有版本号");
        }
        String latest = UpdateVersions.normalize(tag);
        List<ReleaseAsset> assets = new ArrayList<>();
        JsonHub assetsNode = root.get("assets");
        if (assetsNode != null && assetsNode.isArray()) {
            for (JsonHub node : assetsNode.values()) {
                if (node == null || !node.isObject()) {
                    continue;
                }
                String name = text(node, "name");
                String url = text(node, "browser_download_url");
                if (name.isEmpty() || url.isEmpty()) {
                    continue;
                }
                assets.add(new ReleaseAsset(name, platformOf(name), url, longValue(node, "size")));
            }
        }
        boolean available = UpdateVersions.compare(latest, currentVersion) > 0;
        return new UpdateInfo(repo, currentVersion, latest, available,
                text(root, "name"), text(root, "html_url"), text(root, "published_at"),
                text(root, "body"), assets, now);
    }

    /**
     * 按文件名判断产物平台。
     *
     * @param assetName 文件名
     * @return {@code windows} / {@code linux} / {@code macos} / {@code other}
     */
    static String platformOf(String assetName) {
        String lower = assetName == null ? "" : assetName.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".exe") || lower.endsWith(".msi")) {
            return "windows";
        }
        if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || lower.endsWith(".deb")
                || lower.endsWith(".rpm")) {
            return "linux";
        }
        if (lower.endsWith(".dmg") || lower.endsWith(".pkg")) {
            return "macos";
        }
        return "other";
    }

    private static UpdateCheckOutcome errorOutcome(String message) {
        JsonHubBuilder b = JsonHub.getBuilder();
        return new UpdateCheckOutcome(502, b.object(
                b.pair("ok", false),
                b.pair("error", "update-check-failed"),
                b.pair("message", message)).toJson());
    }

    private static String toJson(UpdateInfo info) {
        JsonHubBuilder b = JsonHub.getBuilder();
        List<JsonHub> assets = new ArrayList<>(info.assets().size());
        for (ReleaseAsset asset : info.assets()) {
            assets.add(b.object(
                    b.pair("name", asset.name()),
                    b.pair("platform", asset.platform()),
                    b.pair("url", asset.url()),
                    b.pair("size", asset.size())));
        }
        return b.object(
                b.pair("ok", true),
                b.pair("source", "github"),
                b.pair("repo", info.repo()),
                b.pair("currentVersion", info.currentVersion()),
                b.pair("latestVersion", info.latestVersion()),
                b.pair("updateAvailable", info.updateAvailable()),
                b.pair("releaseName", info.releaseName()),
                b.pair("releaseUrl", info.releaseUrl()),
                b.pair("publishedAt", info.publishedAt()),
                b.pair("notes", info.notes()),
                b.pair("assets", b.array(assets)),
                b.pair("checkedAt", info.checkedAt()))
                .toJson();
    }

    private static String text(JsonHub node, String key) {
        JsonHub value = node.get(key);
        if (value == null) {
            return "";
        }
        return value.optionalString().orElse("");
    }

    private static long longValue(JsonHub node, String key) {
        JsonHub value = node.get(key);
        if (value == null || !value.isNumber()) {
            return 0L;
        }
        return value.longValue();
    }

    private record Cached(UpdateCheckOutcome outcome, long expiresAt) {
    }
}
