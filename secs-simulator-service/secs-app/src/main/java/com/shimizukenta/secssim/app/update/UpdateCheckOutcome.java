package com.shimizukenta.secssim.app.update;

/**
 * 更新检查结果：HTTP 状态码 + JSON 正文。
 *
 * <p>成功是 200；GitHub 不可达、配额受限或响应异常时是 502，
 * 正文里带 {@code error=update-check-failed} 与可读原因。</p>
 *
 * @param status HTTP 状态码
 * @param json   JSON 正文
 */
public record UpdateCheckOutcome(int status, String json) {
}
