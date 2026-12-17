package com.shimizukenta.secssim.app.session;

/**
 * SECS-I（SEMI E4）专属参数。
 *
 * <p>只在 {@link SessionProtocol#SECS1_TCP} 下生效；HSMS-SS 会话忽略它。
 * T3 与 HSMS 共用 {@link HsmsTimeouts#t3()}，所以这里只放 SECS-I 独有的
 * T1/T2/T4、主从位与重试次数。</p>
 *
 * @param master 主站模式（线路争用时不让出）；默认 {@code true}
 * @param retry  重试次数（ENQ/块重发）；默认 3
 * @param t1     字符间超时（秒）；null 用协议层默认 1 秒
 * @param t2     握手中收到 ACK/NAK 的超时（秒）；null 用协议层默认 15 秒
 * @param t4     发完一块后等 ACK 的超时（秒）；null 用协议层默认 45 秒
 */
public record Secs1Options(boolean master, int retry, Double t1, Double t2, Double t4) {

    /** 全部用协议层默认。 */
    public static final Secs1Options DEFAULTS = new Secs1Options(true, 3, null, null, null);

    /**
     * 校验并创建。
     */
    public Secs1Options {
        if (retry < 0) {
            throw new IllegalArgumentException("retry 必须 ≥ 0，实际 " + retry);
        }
        requirePositive(t1, "t1");
        requirePositive(t2, "t2");
        requirePositive(t4, "t4");
    }

    private static void requirePositive(Double seconds, String name) {
        if (seconds != null && seconds <= 0) {
            throw new IllegalArgumentException(name + " 必须大于 0（秒）");
        }
    }

    /**
     * 是否全部等于内置默认（决定写配置时要不要落这一段）。
     *
     * @return {@code true} 表示没有显式配置
     */
    public boolean isDefault() {
        return this.equals(DEFAULTS);
    }

    /**
     * 从 JSON 对象读（缺的键用默认值）。
     *
     * <p>给主机实例的持久化用：{@code host.timeouts_json} 存的就是这一段。</p>
     *
     * @param node JSON 对象；{@code null} 表示全部默认
     * @return 参数
     * @throws IllegalArgumentException 取值非法（负数、非正超时）
     */
    public static Secs1Options fromJson(com.shimizukenta.jsonhub.JsonHub node) {
        if (node == null) {
            return DEFAULTS;
        }
        boolean master = node.get("master") == null || node.get("master").booleanValue();
        int retry = node.get("retry") == null ? DEFAULTS.retry : node.get("retry").intValue();
        return new Secs1Options(master, retry,
                positiveOrNull(node, "t1"), positiveOrNull(node, "t2"), positiveOrNull(node, "t4"));
    }

    private static Double positiveOrNull(com.shimizukenta.jsonhub.JsonHub node, String key) {
        com.shimizukenta.jsonhub.JsonHub value = node.get(key);
        if (value == null) {
            return null;
        }
        double seconds = value.doubleValue();
        if (seconds <= 0) {
            throw new IllegalArgumentException(key + " 必须大于 0（秒），实际 " + seconds);
        }
        return seconds;
    }

    /**
     * 写成 JSON 对象（只写非默认键）。
     *
     * @return JSON 文本
     */
    public String toJson() {
        com.shimizukenta.jsonhub.JsonHubBuilder b = com.shimizukenta.jsonhub.JsonHub.getBuilder();
        java.util.List<com.shimizukenta.jsonhub.JsonObjectPair> pairs = new java.util.ArrayList<>();
        if (this.master != DEFAULTS.master) {
            pairs.add(b.pair("master", this.master));
        }
        if (this.retry != DEFAULTS.retry) {
            pairs.add(b.pair("retry", this.retry));
        }
        if (this.t1 != null) {
            pairs.add(b.pair("t1", this.t1));
        }
        if (this.t2 != null) {
            pairs.add(b.pair("t2", this.t2));
        }
        if (this.t4 != null) {
            pairs.add(b.pair("t4", this.t4));
        }
        return b.object(pairs).toJson();
    }
}
