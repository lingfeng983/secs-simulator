package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.util.Locale;
import java.util.Map;

import com.shimizukenta.jsonhub.JsonHub;
import com.sun.net.httpserver.HttpExchange;

/**
 * 系统域：远程更新检查（{@code GET /api/v2/system/update}）与安装包下载
 * （{@code POST /api/v2/system/update/download}）。
 *
 * <p>检查是只读的：把 GitHub 最新 Release 与当前版本比较后交给界面，由用户决定是否更新。
 * 查询参数 {@code refresh=1} 跳过服务端缓存强制刷新。下载只把安装包落到工作目录，
 * 不启动它——装不装由用户点（ADR-0024）。</p>
 */
final class UpdateHandler extends HttpSupport {

    UpdateHandler(ApiContext context, AccessControl access, AuditSink audit) {
        super(context, access, audit);
    }

    /**
     * GET /api/v2/system/update：检查是否有新版本。
     */
    void handleUpdate(HttpExchange ex) throws IOException {
        String path = ex.getRequestURI().getPath();
        if (ApiPaths.UPDATE_DOWNLOAD.equals(path)) {
            this.handleUpdateDownload(ex);
            return;
        }
        /* HttpServer 按前缀匹配：/api/v2/system/updateXYZ 也会进这里 */
        if (!requireExactPath(ex, ApiPaths.UPDATE)) {
            return;
        }
        if (!requireRole(ex, ApiRole.VIEWER)) {
            return;
        }
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "GET");
            return;
        }

        Map<String, String> query = parseQuery(ex.getRequestURI().getRawQuery());
        String raw = query.getOrDefault("refresh", "").trim().toLowerCase(Locale.ROOT);
        boolean force;
        if (raw.isEmpty() || "0".equals(raw) || "false".equals(raw)) {
            force = false;
        } else if ("1".equals(raw) || "true".equals(raw)) {
            force = true;
        } else {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-refresh\"}");
            return;
        }

        UpdateCheckResult result = this.context.updateCheck(force);
        if (result == null) {
            respond(ex, 503, "{\"ok\":false,\"error\":\"update-check-unavailable\"}");
            return;
        }
        respond(ex, result.status(), result.json());
    }

    /**
     * POST /api/v2/system/update/download：把最新发布里的安装包下载到工作目录。
     *
     * <p>体：{@code {"asset":"SECS.Simulator_3.8.0_x64-setup.exe"}}。只下载不安装：
     * 落盘后把路径、大小与 SHA-256 交给界面，用户确认后再由桌面壳启动安装程序
     * （ADR-0024）。下载会改本机状态，落审计。</p>
     */
    private void handleUpdateDownload(HttpExchange ex) throws IOException {
        if (!requireRole(ex, ApiRole.OPERATOR)) {
            return;
        }
        if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
            respondMethodNotAllowed(ex, "POST");
            return;
        }
        String body = readBody(ex, MAX_BODY_BYTES);
        JsonHub root;
        try {
            root = JsonHub.fromJson(body);
        } catch (RuntimeException e) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
            return;
        }
        if (root == null || !root.isObject()) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-body\"}");
            return;
        }
        String asset = str(root, "asset").trim();
        if (asset.isEmpty()) {
            respond(ex, 400, "{\"ok\":false,\"error\":\"bad-asset\"}");
            return;
        }
        UpdateCheckResult result = this.context.updateDownload(asset);
        if (result == null) {
            respond(ex, 503, "{\"ok\":false,\"error\":\"update-download-unavailable\"}");
            return;
        }
        audit(ex, "update-download", asset, result.status() == 200 ? "ok" : "failed");
        respond(ex, result.status(), result.json());
    }
}
