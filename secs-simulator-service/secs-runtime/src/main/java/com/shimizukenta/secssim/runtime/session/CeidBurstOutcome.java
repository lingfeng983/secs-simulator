package com.shimizukenta.secssim.runtime.session;

/**
 * CEID 压测单条触发结果。
 *
 * <p>压测要回答的是「主机到底收到了多少条 S6F11」，所以「真实发出」与
 * 「被 S2F37 禁用跳过」「设备不在线跳过」必须分开，不能一概记成成功。</p>
 */
public enum CeidBurstOutcome {
    /** 已在当前压测线程同步写入链路（W 位则已等到 S6F12）。 */
    SENT,
    /** CEID 被主机 S2F37 禁用，按规则丢弃。 */
    SKIPPED_DISABLED,
    /** GEM 控制状态非 ONLINE（或无可用连接），未发送。 */
    SKIPPED_OFFLINE,
}
