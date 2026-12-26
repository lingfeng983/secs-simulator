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
 * <p>只做"检查 + 提示"，产物可以由 {@link UpdateDownloader} 代为下载到工作目录，
 * 但装不装、什么时候装仍由用户决定。成功结果缓存 10 分钟，避免界面刷新与多窗口
 * 把匿名 API 配额（60 次/小时）打满；{@code force=true} 绕过缓存。
 * 失败不缓存，下一次请求仍会重试。</p>
 *
 * <p>除最新一版外，还会顺手读一次发布列表，拼出「从当前版本到最新版之间都改了什么」：
 * 落后好几个版本的人想看的是中间那几版，而不是最后一版那几行。列表读不到时
 * 只给最新版的说明，不因此让整个检查失败。</p>
 */
public final class UpdateChecker {

    /** 默认仓库（GitHub owner/name）。 */
    public static final String DEFAULT_REPO = "lingfeng983/secs-simulator";

    /** 成功结果缓存时长（毫秒）。 */
    static final long CACHE_TTL_MS = 10L * 60L * 1000L;

    /** 版本差异摘要最多列几版（再多弹窗也放不下）。 */
    static final int MAX_CHANGES = 10;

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
            UpdateInfo base = parse(json, this.repo, this.currentVersion, now);
            UpdateInfo info = new UpdateInfo(base.repo(), base.currentVersion(), base.latestVersion(),
                    base.updateAvailable(), base.releaseName(), base.releaseUrl(), base.publishedAt(),
                    base.notes(), base.assets(), this.changesBetween(base.latestVersion()), now);
            UpdateCheckOutcome outcome = new UpdateCheckOutcome(200, toJson(info));
            this.cached = new Cached(outcome, info, now + CACHE_TTL_MS);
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
     * 最近一次查到的发布快照：缓存期内直接用，过期或没有时现查一次。
     *
     * <p>下载产物要先知道"这次发布里有哪些文件、地址是什么"，所以走同一个缓存，
     * 免得下载前又打一次 GitHub。</p>
     *
     * @return 发布快照；查不到返回空
     */
    public synchronized java.util.Optional<UpdateInfo> info() {
        UpdateCheckOutcome outcome = this.check(false);
        return outcome.status() == 200 && this.cached != null
                ? java.util.Optional.ofNullable(this.cached.info())
                : java.util.Optional.empty();
    }

    /** 读发布列表，筛出比当前版本新、比最新版旧的正式发布（新→旧）。读不到返回空。 */
    private List<ReleaseChange> changesBetween(String latestVersion) {
        try {
            return parseChanges(this.fetcher.fetchReleases(this.repo), this.currentVersion, latestVersion);
        } catch (IOException | RuntimeException e) {
            /* 差异摘要只是锦上添花：读不到就只给最新版的说明，不能因此整个检查失败 */
            return List.of();
        }
    }

    /**
     * 解析 GitHub {@code /releases} 响应，筛出 {@code current < 版本 < latest} 的正式发布。
     *
     * <p>草稿与预发布版不列：它们不是用户点「更新」会装到的东西，列出来只会让人犹豫。
     * 最新版本身也不列——它的说明就在弹窗顶部，重复一遍反而把中间的版本挤下去。</p>
     *
     * @param json           发布列表 JSON 原文
     * @param currentVersion 当前版本
     * @param latestVersion  最新版本
     * @return 差异摘要（新→旧，最多 {@link #MAX_CHANGES} 条）
     */
    static List<ReleaseChange> parseChanges(String json, String currentVersion, String latestVersion) {
        JsonHub root;
        try {
            root = JsonHub.fromJson(json);
        } catch (RuntimeException e) {
            /* 列表读不懂：当作没有差异摘要——调用方的语义是"读不到就只给最新版的说明" */
            return List.of();
        }
        if (root == null || !root.isArray()) {
            return List.of();
        }
        List<ReleaseChange> changes = new ArrayList<>();
        for (JsonHub node : root.values()) {
            if (node == null || !node.isObject()) {
                continue;
            }
            if (booleanValue(node, "draft") || booleanValue(node, "prerelease")) {
                continue;
            }
            String tag = text(node, "tag_name");
            if (tag.isEmpty()) {
                continue;
            }
            String version = UpdateVersions.normalize(tag);
            if (UpdateVersions.compare(version, currentVersion) <= 0
                    || UpdateVersions.compare(version, latestVersion) >= 0) {
                continue;
            }
            changes.add(new ReleaseChange(version, text(node, "name"),
                    text(node, "published_at"), text(node, "body")));
        }
        changes.sort((left, right) -> UpdateVersions.compare(right.version(), left.version()));
        return changes.size() > MAX_CHANGES ? List.copyOf(changes.subList(0, MAX_CHANGES)) : List.copyOf(changes);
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
                text(root, "body"), assets, List.of(), now);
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
        List<JsonHub> changes = new ArrayList<>(info.changes().size());
        for (ReleaseChange change : info.changes()) {
            changes.add(b.object(
                    b.pair("version", change.version()),
                    b.pair("name", change.name()),
                    b.pair("publishedAt", change.publishedAt()),
                    b.pair("notes", change.notes())));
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
                b.pair("changes", b.array(changes)),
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

    private static boolean booleanValue(JsonHub node, String key) {
        JsonHub value = node.get(key);
        return value != null && value.optionalBoolean().orElse(false);
    }

    private static long longValue(JsonHub node, String key) {
        JsonHub value = node.get(key);
        if (value == null || !value.isNumber()) {
            return 0L;
        }
        return value.longValue();
    }

    private record Cached(UpdateCheckOutcome outcome, UpdateInfo info, long expiresAt) {
    }
}
