package com.shimizukenta.secssim.app.session;

/**
 * 会话状态。
 */
public enum SessionState {

    /** 已创建，尚未打开端口。 */
    CREATED,

    /** 正在打开（绑定端口 / 建立连接）。 */
    OPENING,

    /** 端口已打开。 */
    OPEN,

    /** 正在关闭。 */
    CLOSING,

    /**
     * 已断开，但会话对象仍可复用（reconnect() 会再开一次）。
     *
     * <p>与 {@link #CLOSED} 分开的原因：{@code disconnect()} 只是断链，
     * 模型 / 值来源 / 钉值 / 计划启用态都留在对象里；而 {@code close()} 是销毁。
     * 两者都标成 CLOSED 时，调用方分不清"还能不能重连"。</p>
     */
    DISCONNECTED,

    /** 已关闭（对象已销毁，不可复用）。 */
    CLOSED,

    /** 打开或运行失败。 */
    FAILED
}
