package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.util.Locale;
import java.util.Map;

import com.sun.net.httpserver.HttpExchange;

/**
 * 系统域：远程更新检查（{@code GET /api/v2/system/update}）。
 *
 * <p>只读：把 GitHub 最新 Release 与当前版本比较后交给界面，由用户决定是否下载。
 * 查询参数 {@code refresh=1} 跳过服务端缓存强制刷新。</p>
 */
final class UpdateHandler extends HttpSupport {

    UpdateHandler(ApiContext context, AccessControl access, AuditSink audit) {
        super(context, access, audit);
    }

    /**
     * GET /api/v2/system/update：检查是否有新版本。
     */
    void handleUpdate(HttpExchange ex) throws IOException {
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
}
