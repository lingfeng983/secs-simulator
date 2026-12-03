package com.shimizukenta.secssim.api.http;

import java.net.URI;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * 可信来源（Origin）白名单。
 *
 * <p>跨站写保护与 CORS 回显共用这一份名单：两边的判定口径必须一致，
 * 否则会出现「CORS 放行但写被拒」或反过来的别扭组合，
 * 排障时根本看不出是哪一边拦的。</p>
 *
 * <p>为什么不能拿请求自己的 {@code Host} 头当基准：DNS 重绑定下
 * 恶意页面的域名解析到 127.0.0.1，浏览器发来的 {@code Host} 与
 * {@code Origin} 都是那个域名——两者相等，却与本机毫无关系。
 * 基准必须是<b>固定的</b>主机名集合。</p>
 */
final class TrustedOrigins {

    /** 判定结果。 */
    enum Verdict {

        /** 在白名单里：可以写。 */
        TRUSTED,

        /** 解析得出主机名，但不在白名单里：一定是跨站。 */
        UNTRUSTED,

        /** 解析不出主机名（{@code Origin: null}、非法来源）：只能退回 {@code Sec-Fetch-Site} 判定。 */
        UNKNOWN
    }

    /** 本机回环：浏览器里打开的就是这几台。 */
    private static final Set<String> LOOPBACK_HOSTS = Set.of("127.0.0.1", "localhost", "::1");

    /**
     * Tauri webview 的来源前缀。
     *
     * <p>Windows 用 {@code http(s)://tauri.localhost}，其余平台用 {@code tauri://localhost}。
     * 端口是可选的（{@code http://tauri.localhost:1420}）。</p>
     */
    private static final List<String> TAURI_PREFIXES =
            List.of("tauri://localhost", "http://tauri.localhost", "https://tauri.localhost");

    /** 通配绑定地址：不是可信来源（浏览器不会拿它当源）。 */
    private static final Set<String> WILDCARD_HOSTS = Set.of("0.0.0.0", "::", "*");

    /** 允许的主机名（小写、不含端口）：不限 scheme 与端口。 */
    private final Set<String> hosts;

    /** 允许的完整来源（小写、精确匹配）。 */
    private final Set<String> origins;

    /**
     * 内网地址字面量是否可信。
     *
     * <p>本工具的定位是「车间/实验室内部使用，远程访问一律直连」
     * （见 ADR 0018），默认绑 {@code 0.0.0.0}。操作员从另一台机器打开
     * {@code http://192.168.1.50:8080} 时，浏览器发来的 {@code Origin}
     * 就是那个内网地址——它不在任何固定白名单里，却是最正常不过的用法。
     * 所以内网地址字面量直接判可信。</p>
     *
     * <p>这不削弱 DNS 重绑定防护：重绑定靠的是<b>攻击者自己的域名</b>
     * （{@code evil.com}）解析到 127.0.0.1，{@code Origin} 里出现的是那个
     * 域名而不是地址字面量，仍然走上面的白名单判定并被判不可信。
     * 攻击者要让 {@code Origin} 变成内网地址字面量，就得让受害者直接访问
     * 那个 IP——那本来就是同源访问，构不成跨站。</p>
     *
     * @param host 主机名（已去端口、小写）
     * @return 是内网/回环地址字面量返回 true
     */
    private static boolean isPrivateLiteral(String host) {
        /* IPv4：10/8、172.16/12、192.168/16、127/8、169.254/16 */
        if (host.matches("10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}")
                || host.matches("192\\.168\\.\\d{1,3}\\.\\d{1,3}")
                || host.matches("169\\.254\\.\\d{1,3}\\.\\d{1,3}")
                || host.matches("127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}")) {
            return true;
        }
        if (host.matches("172\\.(1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}")) {
            return true;
        }
        /* IPv6：链路本地 fe80::/10、唯一本地 fc00::/7
           必须先确认这是个 IPv6 字面量（含冒号）：只看 "fc"/"fd" 开头的话，
           "fd.evil.com" 这种普通域名也会被判成内网地址，
           DNS 重绑定（攻击者域名解析到 127.0.0.1）就又能绕过了。 */
        if (host.indexOf(':') >= 0
                && (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))) {
            return true;
        }
        return false;
    }

    /**
     * 构造白名单。
     *
     * @param bindHost    服务器的绑定地址（{@code null} 或通配地址时忽略）
     * @param extraOrigin 额外的可信来源：带 scheme 的按完整来源精确匹配，
     *                    不带 scheme 的按主机名匹配；可为空
     */
    TrustedOrigins(String bindHost, Collection<String> extraOrigin) {
        Set<String> hostSet = new LinkedHashSet<>(LOOPBACK_HOSTS);
        Set<String> originSet = new LinkedHashSet<>();

        String bind = normalizeHost(bindHost);
        if (bind != null && !WILDCARD_HOSTS.contains(bind)) {
            hostSet.add(bind);
        }

        if (extraOrigin != null) {
            for (String extra : extraOrigin) {
                if (extra == null) {
                    continue;
                }
                String trimmed = extra.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                if (trimmed.contains("://")) {
                    originSet.add(trimmed.toLowerCase(Locale.ROOT));
                } else {
                    String host = normalizeHost(trimmed);
                    if (host != null) {
                        hostSet.add(host);
                    }
                }
            }
        }

        this.hosts = Set.copyOf(hostSet);
        this.origins = Set.copyOf(originSet);
    }

    /**
     * 判定一个来源。
     *
     * @param origin {@code Origin} 头的原值
     * @return 判定结果
     */
    Verdict verify(String origin) {
        if (origin == null) {
            return Verdict.UNKNOWN;
        }
        String lower = origin.trim().toLowerCase(Locale.ROOT);
        if (lower.isEmpty() || "null".equals(lower)) {
            /* file:// 页面或 sandbox iframe：解析不出主机名，不能当同源 */
            return Verdict.UNKNOWN;
        }
        if (this.origins.contains(lower)) {
            return Verdict.TRUSTED;
        }
        for (String prefix : TAURI_PREFIXES) {
            /* 只认前缀本身、端口与路径后缀：
               "http://tauri.localhost.evil.com" 不是桌面壳的来源，不能放行 */
            if (lower.equals(prefix)
                    || lower.startsWith(prefix + ":")
                    || lower.startsWith(prefix + "/")) {
                return Verdict.TRUSTED;
            }
        }
        String host = hostOf(origin);
        if (host == null) {
            return Verdict.UNKNOWN;
        }
        if (this.hosts.contains(host)) {
            return Verdict.TRUSTED;
        }
        /* 内网地址字面量：见 isPrivateLiteral 的说明 */
        return isPrivateLiteral(host) ? Verdict.TRUSTED : Verdict.UNTRUSTED;
    }

    /** 来源是否可信（等价于 {@link #verify} 返回 {@link Verdict#TRUSTED}）。 */
    boolean isTrusted(String origin) {
        return verify(origin) == Verdict.TRUSTED;
    }

    /** 取来源里的主机名；取不出时返回 {@code null}。 */
    private static String hostOf(String origin) {
        try {
            URI uri = URI.create(origin.trim());
            String host = uri.getHost();
            if (host == null) {
                /* 无 scheme 的写法（"localhost:5173"）getHost() 返回 null，退回 authority */
                host = uri.getAuthority();
            }
            return normalizeHost(host);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** 归一化主机名：去端口、去 IPv6 方括号、转小写。 */
    private static String normalizeHost(String host) {
        if (host == null) {
            return null;
        }
        String value = host.trim().toLowerCase(Locale.ROOT);
        if (value.isEmpty()) {
            return null;
        }
        /* URI 对 IPv6 字面量返回 "[::1]"：比较前去掉方括号 */
        if (value.startsWith("[") && value.endsWith("]")) {
            value = value.substring(1, value.length() - 1);
        }
        /* 去端口：只有一个冒号时才是 host:port（"::1" 里有两个，不能动） */
        int colon = value.lastIndexOf(':');
        if (colon > 0 && value.indexOf(':') == colon) {
            value = value.substring(0, colon);
        }
        return value;
    }
}
