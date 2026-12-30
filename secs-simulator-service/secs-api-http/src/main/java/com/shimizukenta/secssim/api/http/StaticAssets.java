package com.shimizukenta.secssim.api.http;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.Locale;

import com.sun.net.httpserver.HttpExchange;

/**
 * 静态前端托管（从 {@link HttpApiServer} 摘出）。
 *
 * <p>找不到文件时回落到 {@code index.html}（给 SPA 用），但只对没有已知静态扩展名的路径回落：
 * 打错的 {@code /app.js} 应老实返回 404，而不是拿一页 HTML 冒充脚本。
 * 路径先 normalize 再校验前缀，挡住 {@code ../} 穿越。</p>
 */
final class StaticAssets {

    /**
     * 已知的静态资源扩展名。
     *
     * <p>只有这些扩展名打不中时才回 404；其它带点的路径（客户端路由）回落到 index.html。</p>
     */
    private static final java.util.Set<String> ASSET_EXTENSIONS = java.util.Set.of(
            "js", "mjs", "cjs", "css", "map", "json", "html", "htm", "txt", "xml", "csv",
            "png", "jpg", "jpeg", "gif", "svg", "ico", "webp", "avif",
            "woff", "woff2", "ttf", "otf", "eot", "wasm", "pdf");

    private StaticAssets() {
    }

    /** 静态资源根目录：转成绝对的真实路径，前缀校验才有意义。 */
    static Path normalizeRoot(Path webRoot) throws IOException {
        if (webRoot == null) {
            return null;
        }

        Path root = webRoot.toAbsolutePath().normalize();
        if (!Files.isDirectory(root)) {
            throw new IOException("web root is not a directory: " + root);
        }
        return root;
    }

    /**
     * 处理静态资源请求。
     *
     * <p>读类资源接受 HEAD：探测存在性/大小是标准用法。</p>
     */
    static void serve(HttpExchange ex, Path webRoot) throws IOException {
        boolean head = "HEAD".equalsIgnoreCase(ex.getRequestMethod());
        if (!"GET".equalsIgnoreCase(ex.getRequestMethod()) && !head) {
            HttpSupport.respondMethodNotAllowed(ex, "GET, HEAD");
            return;
        }

        String path = ex.getRequestURI().getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/index.html";
        }

        if (webRoot == null) {
            /* 纯 API 模式（没有 --web-root）：任何非 API 路径都按 JSON 404 回 */
            HttpSupport.respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }

        /* /api 下没有注册的路径不能回落到 index.html：客户端把端点拼错了
           应该看到 JSON 404，而不是 200 + 一页 HTML（那会让调用方以为请求成功）。 */
        if (path.equals("/api") || path.startsWith("/api/")) {
            HttpSupport.respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }

        Path target;
        try {
            target = webRoot.resolve(path.substring(1)).normalize();
        } catch (java.nio.file.InvalidPathException e) {
            /* 百分号解码后可能留下 NUL 等非法字符（%00）：是路径非法，不是服务端故障。 */
            HttpSupport.respond(ex, 400, "{\"ok\":false,\"error\":\"bad-path\"}");
            return;
        }
        if (!target.startsWith(webRoot)) {
            HttpSupport.respond(ex, 403, "{\"ok\":false,\"error\":\"forbidden\"}");
            return;
        }

        if (!Files.isRegularFile(target)) {
            if (isAssetPath(path)) {
                /* 真·静态资源打不中：老实回 404，不能拿一页 HTML 冒充脚本 */
                HttpSupport.respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
                return;
            }
            /* 客户端路由（如 /device/lot.1）带点：回 index.html 交给前端路由。 */
            target = webRoot.resolve("index.html");
        }
        if (!Files.isRegularFile(target)) {
            HttpSupport.respond(ex, 404, "{\"ok\":false,\"error\":\"not-found\"}");
            return;
        }

        FileTime modified = Files.getLastModifiedTime(target);
        long size = Files.size(target);
        boolean gzip = isCompressible(target) && acceptsGzip(ex.getRequestHeaders().getFirst("Accept-Encoding"));
        /* 压缩与未压缩表示的 ETag 必须区分，否则换浏览器编码偏好时会误吃 304 */
        String etag = "\"" + size + "-" + modified.toMillis() + (gzip ? "-gz" : "") + "\"";

        if (etag.equals(ex.getRequestHeaders().getFirst("If-None-Match"))) {
            ex.getResponseHeaders().add("ETag", etag);
            ex.getResponseHeaders().add("Cache-Control", "no-cache");
            if (gzip) {
                ex.getResponseHeaders().add("Content-Encoding", "gzip");
            }
            ex.getResponseHeaders().add("Vary", "Accept-Encoding");
            ex.sendResponseHeaders(304, -1);
            ex.close();
            return;
        }

        byte[] body = Files.readAllBytes(target);
        if (gzip) {
            body = gzip(body);
        }
        ex.getResponseHeaders().add("Content-Type", contentType(target));
        ex.getResponseHeaders().add("Cache-Control", "no-cache");
        ex.getResponseHeaders().add("ETag", etag);
        ex.getResponseHeaders().add("X-Content-Type-Options", "nosniff");
        ex.getResponseHeaders().add("Vary", "Accept-Encoding");
        if (gzip) {
            ex.getResponseHeaders().add("Content-Encoding", "gzip");
        }
        ex.sendResponseHeaders(200, body.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(body);
        }
    }

    /** 文本类资源才压缩：png/woff2 本身已压缩，压了反而变大还费 CPU。 */
    private static boolean isCompressible(Path file) {
        String type = contentType(file);
        return type.startsWith("text/") || type.startsWith("application/json")
                || type.startsWith("application/wasm") || type.startsWith("image/svg+xml");
    }

    /** 解析 Accept-Encoding：包含 gzip 且未显式 q=0 时启用。 */
    static boolean acceptsGzip(String header) {
        if (header == null) {
            return false;
        }
        for (String part : header.toLowerCase(Locale.ROOT).split(",")) {
            String token = part.trim();
            if (token.startsWith("gzip") || token.startsWith("*")) {
                int qIdx = token.indexOf("q=");
                if (qIdx >= 0) {
                    String q = token.substring(qIdx + 2).trim();
                    if (q.startsWith("0") && !q.startsWith("0.")) {
                        continue;
                    }
                    if (q.equals("0") || q.equals("0.0") || q.equals("0.00") || q.equals("0.000")) {
                        continue;
                    }
                }
                return true;
            }
        }
        return false;
    }

    private static byte[] gzip(byte[] raw) throws IOException {
        java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream(Math.max(256, raw.length / 3));
        try (java.util.zip.GZIPOutputStream gz = new java.util.zip.GZIPOutputStream(buffer)) {
            gz.write(raw);
        }
        return buffer.toByteArray();
    }

    /** 路径最后一段是不是已知的静态资源（{@code /a/b.js} 是，{@code /device/lot.1} 不是）。 */
    private static boolean isAssetPath(String path) {
        int slash = path.lastIndexOf('/');
        String last = slash >= 0 ? path.substring(slash + 1) : path;
        int dot = last.lastIndexOf('.');
        if (dot <= 0) {
            return false;
        }
        return ASSET_EXTENSIONS.contains(last.substring(dot + 1).toLowerCase(Locale.ROOT));
    }

    /** 静态资源的 Content-Type：按扩展名猜，未知类型按二进制流。 */
    private static String contentType(Path file) {
        String name = file.getFileName().toString().toLowerCase(Locale.ROOT);
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1) : "";

        return switch (ext) {
            case "html", "htm" -> "text/html; charset=utf-8";
            case "js", "mjs" -> "text/javascript; charset=utf-8";
            case "css" -> "text/css; charset=utf-8";
            case "json", "map" -> "application/json; charset=utf-8";
            case "svg" -> "image/svg+xml";
            case "png" -> "image/png";
            case "jpg", "jpeg" -> "image/jpeg";
            case "gif" -> "image/gif";
            case "ico" -> "image/x-icon";
            case "webp" -> "image/webp";
            case "woff" -> "font/woff";
            case "woff2" -> "font/woff2";
            case "ttf" -> "font/ttf";
            case "txt" -> "text/plain; charset=utf-8";
            case "wasm" -> "application/wasm";
            default -> "application/octet-stream";
        };
    }
}
