package com.shimizukenta.secssim.app.session;

import java.util.Locale;

/**
 * 会话/主机实例使用的传输协议。
 *
 * <p>目前支持两种，都跑在 TCP 之上：</p>
 * <ul>
 *   <li>{@link #HSMS_SS}：SEMI E37.1 HSMS-SS（单会话），默认；</li>
 *   <li>{@link #SECS1_TCP}：SEMI E4 SECS-I 跑在 TCP 连接上（ENQ/EOT/ACK/NAK 握手 +
 *       10 字节头 + 分块校验和），对应协议层的 {@code secs1ontcpip} 实现。</li>
 * </ul>
 *
 * <p>配置里的取值就是 {@link #id()}（{@code hsms-ss} / {@code secs1-tcp}）。</p>
 */
public enum SessionProtocol {

    /** HSMS-SS（E37.1）。 */
    HSMS_SS("hsms-ss"),

    /** SECS-I over TCP/IP（E4）。 */
    SECS1_TCP("secs1-tcp");

    private final String id;

    SessionProtocol(String id) {
        this.id = id;
    }

    /**
     * 配置/接口里的取值。
     *
     * @return 协议标识
     */
    public String id() {
        return this.id;
    }

    /**
     * 是否 SECS-I 系列（决定要不要读 T1/T2/T4、重试次数等 SECS-I 专属参数）。
     *
     * @return {@code true} 表示 SECS-I
     */
    public boolean isSecs1() {
        return this == SECS1_TCP;
    }

    /**
     * 解析配置里的取值；空/缺省按默认协议（{@link #HSMS_SS}）。
     *
     * @param text 配置文本
     * @return 协议
     * @throws IllegalArgumentException 不认识的取值
     */
    public static SessionProtocol parse(String text) {
        if (text == null || text.isBlank()) {
            return HSMS_SS;
        }
        String normalized = text.trim().toLowerCase(Locale.ROOT).replace('_', '-');
        for (SessionProtocol protocol : values()) {
            if (protocol.id.equals(normalized)) {
                return protocol;
            }
        }
        throw new IllegalArgumentException("未知协议: " + text + "（可选 hsms-ss / secs1-tcp）");
    }
}
