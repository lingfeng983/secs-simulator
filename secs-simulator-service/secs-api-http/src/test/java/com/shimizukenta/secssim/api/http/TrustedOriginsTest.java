package com.shimizukenta.secssim.api.http;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

/**
 * 可信来源白名单的判定口径。
 *
 * <p>这套名单同时管着「跨站写保护」与「CORS 回显」：一边放行一边拒绝，
 * 排障时根本看不出是哪边拦的。更要紧的是 DNS 重绑定——恶意页面的域名
 * 解析到 127.0.0.1，浏览器发来的 {@code Origin} 是<b>那个域名</b>而不是
 * 地址字面量，所以判定基准必须是固定的主机名集合，绝不能拿请求自己的
 * {@code Host} 头当基准（两者在重绑定下相等，却与本机毫无关系）。</p>
 *
 * <p>这里逐条钉住判定结果：哪条断言放松了，缺陷就会悄悄回来。</p>
 */
class TrustedOriginsTest {

    /** 绑定地址取通配：默认绑 0.0.0.0（ADR 0018 的内网直连定位）。 */
    private static TrustedOrigins defaults() {
        return new TrustedOrigins("0.0.0.0", List.of());
    }

    @Test
    void 回环来源可信() {
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://127.0.0.1:8080"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://localhost:5173"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://[::1]:8080"));
    }

    @Test
    void 桌面壳来源可信() {
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("tauri://localhost"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://tauri.localhost"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://tauri.localhost:1420"));
    }

    @Test
    void 看起来像桌面壳的域名不可信() {
        /* "http://tauri.localhost.evil.com" 以桌面壳来源开头，但不是桌面壳 */
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://tauri.localhost.evil.com"));
    }

    @Test
    void 外部域名不可信() {
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://evil.com"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("https://attacker.example:8443"));
    }

    @Test
    void 以内网网段字头开头的域名不可信() {
        /* "fd.evil.com" 是攻击者自己注册的域名，解析到 127.0.0.1 就能做 DNS 重绑定。
           它不能因为网段字头像 IPv6 唯一本地地址（fc00::/7）就被当成内网地址放行。 */
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://fd.evil.com"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://fc.evil.com"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://fe80.evil.com"));
    }

    @Test
    void 内网地址字面量可信() {
        /* 车间/实验室内部使用：操作员从另一台机器直连 http://192.168.1.50:8080 */
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://192.168.1.50:8080"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://10.0.0.5:8080"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://172.16.3.4:8080"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://172.31.255.254"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://169.254.1.1"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://[fe80::1]:8080"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://[fd00::1]:8080"));
    }

    @Test
    void 边界外的公网地址不可信() {
        /* 172.32.0.1 已经出了 172.16.0.0/12，是公网地址 */
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://172.32.0.1"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://8.8.8.8"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://11.0.0.1"));
    }

    @Test
    void 解析不出主机名的来源只能退回弱判定() {
        TrustedOrigins origins = defaults();
        assertEquals(TrustedOrigins.Verdict.UNKNOWN, origins.verify(null));
        assertEquals(TrustedOrigins.Verdict.UNKNOWN, origins.verify("null"));
        assertEquals(TrustedOrigins.Verdict.UNKNOWN, origins.verify(""));
        assertFalse(origins.isTrusted("null"));
    }

    @Test
    void 绑定的具体地址可信且优先() {
        TrustedOrigins origins = new TrustedOrigins("10.1.2.3", List.of());
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://10.1.2.3:8080"));
        /* 通配绑定地址本身不算来源 */
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://0.0.0.0:8080"));
    }

    @Test
    void 额外白名单两种写法都认() {
        /* 带 scheme 的按完整来源精确匹配，不带 scheme 的按主机名匹配 */
        TrustedOrigins origins = new TrustedOrigins("0.0.0.0", List.of("https://ops.example.com", "lab-gw"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("https://ops.example.com"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://ops.example.com"));
        assertEquals(TrustedOrigins.Verdict.TRUSTED, origins.verify("http://lab-gw:8080"));
    }

    @Test
    void 额外白名单里的域名字面量匹配不到子域() {
        TrustedOrigins origins = new TrustedOrigins("0.0.0.0", List.of("ops.example.com"));
        assertTrue(origins.isTrusted("http://ops.example.com"));
        assertEquals(TrustedOrigins.Verdict.UNTRUSTED, origins.verify("http://evil.ops.example.com"));
    }
}
